// Porphyrio の補助アプリ（Chrome の Native Messaging ホスト）
//
// 拡張機能の代わりに、ファイルの保存・移動・エクスプローラーでの表示を行う。通信はしない
// やり取りの形式と設計上の判断は DESIGN.md の「補助アプリ」を参照
//
// Windows 標準の csc.exe（C# 5 まで）でビルドするため、それより新しい構文は使わない

using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("Porphyrio Native Host")]
[assembly: AssemblyVersion("1.0.0.0")]
// 指定しないと、260 文字を超えるパスを扱えない古い動作になる
[assembly: TargetFramework(".NETFramework,Version=v4.6.2")]

namespace Porphyrio
{
    // 拡張機能に code を返すエラー
    class HostException : Exception
    {
        public readonly string Code;

        public HostException(string code, string message) : base(message)
        {
            Code = code;
        }
    }

    static class Program
    {
        // やり取りの形式のバージョン。src/scripts/native.js の PROTOCOL とそろえる
        const int Protocol = 1;
        const int MaxMessageBytes = 64 * 1024 * 1024;
        const string TempSuffix = ".porphyrio-tmp";

        // {投稿者}/{ポストID}_{n}.{拡張子}。画像以外の拡張子では書き込まない
        static readonly Regex RelativePath = new Regex(
            @"\A(?<folder>[^\\/:*?""<>|\x00-\x1f]+)/(?<name>[0-9]+_[0-9]+\.(jpg|jpeg|jfif|png|webp|gif|avif|heic))\z",
            RegexOptions.IgnoreCase);
        static readonly Regex ReservedName = new Regex(@"\A(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?\z", RegexOptions.IgnoreCase);

        static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        static readonly string ConfigPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "config.json");

        // フォルダ選択の画面で選ばれ、まだ確定していないフォルダ
        static string picked;
        static Upload upload;

        [STAThread]
        static int Main()
        {
            using (Stream input = Console.OpenStandardInput())
            using (Stream output = Console.OpenStandardOutput())
            {
                try
                {
                    Dictionary<string, object> request;
                    while ((request = ReadMessage(input)) != null)
                    {
                        WriteMessage(output, Handle(request));
                    }
                    return 0;
                }
                catch (IOException)
                {
                    return 1; // 拡張機能との接続が切れた
                }
                finally
                {
                    DiscardUpload();
                }
            }
        }

        // --- メッセージ（4 バイトの長さ + UTF-8 の JSON） ---

        static byte[] ReadExactly(Stream input, int length)
        {
            byte[] buffer = new byte[length];
            int offset = 0;
            while (offset < length)
            {
                int read = input.Read(buffer, offset, length - offset);
                if (read == 0)
                {
                    return null;
                }
                offset += read;
            }
            return buffer;
        }

        static Dictionary<string, object> ReadMessage(Stream input)
        {
            byte[] header = ReadExactly(input, 4);
            if (header == null)
            {
                return null;
            }
            int length = BitConverter.ToInt32(header, 0);
            if (length < 0 || length > MaxMessageBytes)
            {
                throw new IOException("invalid message length");
            }
            byte[] body = ReadExactly(input, length);
            return body == null ? null : Json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(body));
        }

        static void WriteMessage(Stream output, Dictionary<string, object> message)
        {
            byte[] body = Encoding.UTF8.GetBytes(Json.Serialize(message));
            output.Write(BitConverter.GetBytes(body.Length), 0, 4);
            output.Write(body, 0, body.Length);
            output.Flush();
        }

        static Dictionary<string, object> Handle(Dictionary<string, object> request)
        {
            try
            {
                Dictionary<string, object> response = Dispatch(request);
                response["ok"] = true;
                return response;
            }
            catch (Exception e)
            {
                return new Dictionary<string, object> { { "ok", false }, { "code", ErrorCode(e) }, { "message", e.Message } };
            }
        }

        static Dictionary<string, object> Dispatch(Dictionary<string, object> request)
        {
            string command = Text(request, "command");
            switch (command)
            {
                case "hello":
                    return new Dictionary<string, object> { { "protocol", Protocol }, { "root", LoadRoot() } };
                case "pickFolder":
                    return PickFolder(Text(request, "title"));
                case "commitFolder":
                    return CommitFolder();
                case "checkFolder":
                    RequireRoot(request);
                    return new Dictionary<string, object>();
                case "beginSave":
                    return BeginSave(request);
                case "writeChunk":
                    return WriteChunk(request);
                case "endSave":
                    return EndSave();
                case "move":
                    return MoveFiles(request);
                case "show":
                    return Show(Text(request, "path"));
                default:
                    throw new HostException("invalid-request", "unknown command: " + command);
            }
        }

        static string Text(Dictionary<string, object> request, string key)
        {
            object value;
            return request.TryGetValue(key, out value) ? value as string : null;
        }

        static string ErrorCode(Exception e)
        {
            HostException host = e as HostException;
            if (host != null)
            {
                return host.Code;
            }
            int win32 = Marshal.GetHRForException(e) & 0xFFFF;
            if (e is IOException && (win32 == 112 || win32 == 39)) // ERROR_DISK_FULL, ERROR_HANDLE_DISK_FULL
            {
                return "disk-full";
            }
            return e is UnauthorizedAccessException ? "access-denied" : "io-error";
        }

        // --- 保存先 ---

        static string LoadRoot()
        {
            if (!File.Exists(ConfigPath))
            {
                return null;
            }
            try
            {
                return Text(Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(ConfigPath, Encoding.UTF8)), "root");
            }
            catch (ArgumentException)
            {
                return null; // 壊れている。保存先を選び直してもらう
            }
        }

        // 拡張機能が思っている保存先（root）が、このアプリの設定と同じで、今も使えることを確かめる
        static string RequireRoot(Dictionary<string, object> request)
        {
            string root = LoadRoot();
            if (root == null || !SamePath(root, Text(request, "root")))
            {
                throw new HostException("root-mismatch", "the folder is not configured in the host");
            }
            // 外付けドライブが外れているときなどに、別の場所にフォルダを作ってしまわないよう、保存先自体は作らない
            if (!Directory.Exists(root))
            {
                throw new HostException("root-missing", root);
            }
            return root;
        }

        static bool SamePath(string a, string b)
        {
            return string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
        }

        // 保存先の下のパスにする。保存先の外を指すもの・決まった形でないものは受け付けない
        static string ResolveTarget(string root, string relative)
        {
            Match match = RelativePath.Match(relative ?? "");
            string folder = match.Groups["folder"].Value;
            if (!match.Success || folder.EndsWith(".") || folder.EndsWith(" ") || ReservedName.IsMatch(folder))
            {
                throw new HostException("invalid-path", relative);
            }
            string prefix = root.EndsWith("\\") ? root : root + "\\";
            string target = Path.GetFullPath(prefix + folder + "\\" + match.Groups["name"].Value);
            if (!target.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                throw new HostException("invalid-path", relative);
            }
            return target;
        }

        static Dictionary<string, object> PickFolder(string title)
        {
            picked = null;
            string path = FolderDialog.Show(title, LoadRoot());
            if (path == null)
            {
                return new Dictionary<string, object> { { "path", null } };
            }
            path = Path.GetFullPath(path);
            // 拡張機能の読み込み元を選ぶと、デプロイしたときに画像が消えてしまう
            if (File.Exists(Path.Combine(path, "manifest.json")))
            {
                throw new HostException("extension-folder", path);
            }
            string probe = TempPath(Path.Combine(path, "write-test"));
            try
            {
                using (new FileStream(probe, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.DeleteOnClose))
                {
                }
            }
            catch (Exception e)
            {
                throw new HostException("not-writable", e.Message);
            }
            picked = path;
            return new Dictionary<string, object> { { "path", path } };
        }

        // 直前に選ばれたフォルダを保存先にする。利用者が画面で選んでいないフォルダは指定できない
        static Dictionary<string, object> CommitFolder()
        {
            if (picked == null)
            {
                throw new HostException("invalid-request", "no folder is picked");
            }
            string temp = TempPath(ConfigPath);
            File.WriteAllText(temp, Json.Serialize(new Dictionary<string, object> { { "root", picked } }), new UTF8Encoding(false));
            Rename(temp, ConfigPath, true);
            return new Dictionary<string, object> { { "root", picked } };
        }

        // --- 保存（beginSave → writeChunk を繰り返す → endSave） ---

        class Upload
        {
            public string Target;
            public string Temp;
            public long Size;
            public FileStream Stream;
        }

        static void DiscardUpload()
        {
            if (upload == null)
            {
                return;
            }
            upload.Stream.Dispose();
            TryDelete(upload.Temp);
            upload = null;
        }

        static Dictionary<string, object> BeginSave(Dictionary<string, object> request)
        {
            DiscardUpload();
            string target = ResolveTarget(RequireRoot(request), Text(request, "path"));
            long size = Convert.ToInt64(request["size"]);
            Directory.CreateDirectory(Path.GetDirectoryName(target));
            string temp = TempPath(target);
            upload = new Upload
            {
                Target = target,
                Temp = temp,
                Size = size,
                Stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None),
            };
            return new Dictionary<string, object>();
        }

        static Upload RequireUpload()
        {
            if (upload == null)
            {
                throw new HostException("invalid-request", "no upload in progress");
            }
            return upload;
        }

        static Dictionary<string, object> WriteChunk(Dictionary<string, object> request)
        {
            RequireUpload();
            try
            {
                byte[] data = Convert.FromBase64String(Text(request, "data"));
                upload.Stream.Write(data, 0, data.Length);
            }
            catch
            {
                DiscardUpload();
                throw;
            }
            return new Dictionary<string, object>();
        }

        // すべて書き終えてから置き換える。途中で失敗しても、同名の既存ファイルは壊れない
        static Dictionary<string, object> EndSave()
        {
            Upload current = RequireUpload();
            try
            {
                if (current.Stream.Length != current.Size)
                {
                    throw new HostException("io-error", "size mismatch");
                }
                current.Stream.Flush(true);
                current.Stream.Dispose();
                Rename(current.Temp, current.Target, true);
                return new Dictionary<string, object> { { "path", current.Target } };
            }
            finally
            {
                DiscardUpload();
            }
        }

        // --- 移動 ---

        // items を順に移動し、1 件ずつの結果を返す
        // 続けても同じ失敗を繰り返すとき（空き容量不足など）は、そこで止めて fatal を付ける
        static Dictionary<string, object> MoveFiles(Dictionary<string, object> request)
        {
            string root = RequireRoot(request);
            List<object> results = new List<object>();
            Dictionary<string, object> response = new Dictionary<string, object> { { "results", results } };
            foreach (object value in (IEnumerable)request["items"])
            {
                Dictionary<string, object> item = (Dictionary<string, object>)value;
                Dictionary<string, object> result;
                try
                {
                    result = MoveFile(Text(item, "from"), ResolveTarget(root, Text(item, "to")));
                }
                catch (Exception e)
                {
                    string code = ErrorCode(e);
                    if (code == "disk-full" || !Directory.Exists(root))
                    {
                        response["fatal"] = new Dictionary<string, object>
                        {
                            { "code", code == "disk-full" ? code : "root-missing" }, { "message", e.Message },
                        };
                        break;
                    }
                    result = new Dictionary<string, object> { { "status", "failed" }, { "code", code }, { "message", e.Message } };
                }
                results.Add(result);
            }
            return response;
        }

        static Dictionary<string, object> Moved(string target, bool sourceLeft)
        {
            return new Dictionary<string, object> { { "status", "moved" }, { "path", target }, { "sourceLeft", sourceLeft } };
        }

        static Dictionary<string, object> MoveFile(string from, string target)
        {
            // 移動元として読み取り・削除するのは、移動先と同じ名前（{ポストID}_{n}.{拡張子}）の画像だけ
            if (string.IsNullOrEmpty(from) || !IsAbsolute(from) || !SamePath(Path.GetFileName(from), Path.GetFileName(target)))
            {
                throw new HostException("invalid-path", from);
            }
            string source = Path.GetFullPath(from);
            if (!File.Exists(source))
            {
                // 移動した後、履歴に記録する前に止まったときは、移動先にだけある
                return File.Exists(target) ? Moved(target, false) : new Dictionary<string, object> { { "status", "missing" } };
            }
            if (SamePath(source, target))
            {
                return Moved(target, false);
            }
            if (File.Exists(target))
            {
                // コピーした後、元のファイルを消す前に止まったときは、同じ内容のファイルが両方にある
                if (!SameContent(source, target))
                {
                    throw new HostException("conflict", target);
                }
                return Moved(target, !TryDelete(source));
            }

            Directory.CreateDirectory(Path.GetDirectoryName(target));
            if (Rename(source, target, false))
            {
                return Moved(target, false);
            }

            // 別のドライブ。コピーして内容を確かめてから、元のファイルを消す
            string temp = TempPath(target);
            try
            {
                File.Copy(source, temp);
                File.SetAttributes(temp, FileAttributes.Normal); // 読み取り専用のままだと、仕上げも後始末もできない
                using (FileStream stream = new FileStream(temp, FileMode.Open, FileAccess.ReadWrite))
                {
                    stream.Flush(true);
                }
                File.SetLastWriteTimeUtc(temp, File.GetLastWriteTimeUtc(source));
                if (!SameContent(source, temp))
                {
                    throw new HostException("io-error", "copy verification failed");
                }
                Rename(temp, target, false);
            }
            finally
            {
                TryDelete(temp);
            }
            return Moved(target, !TryDelete(source));
        }

        static bool IsAbsolute(string path)
        {
            return Regex.IsMatch(path, @"\A([A-Za-z]:\\|\\\\[^\\?.])");
        }

        static bool SameContent(string a, string b)
        {
            if (new FileInfo(a).Length != new FileInfo(b).Length)
            {
                return false;
            }
            return Hash(a) == Hash(b);
        }

        static string Hash(string path)
        {
            using (SHA256 sha = SHA256.Create())
            using (FileStream stream = File.OpenRead(path))
            {
                return Convert.ToBase64String(sha.ComputeHash(stream));
            }
        }

        static string TempPath(string path)
        {
            return path + "." + Guid.NewGuid().ToString("N") + TempSuffix;
        }

        // 消せたとき・もともとないときは true
        static bool TryDelete(string path)
        {
            try
            {
                File.Delete(path);
                return true;
            }
            catch (IOException)
            {
                return false;
            }
            catch (UnauthorizedAccessException)
            {
                return false;
            }
        }

        // 名前を変える。別のドライブへは移せないため false を返す（File.Move は確かめずにコピーしてしまうので使わない）
        static bool Rename(string from, string to, bool overwrite)
        {
            const int ReplaceExisting = 1;
            const int WriteThrough = 8;
            const int NotSameDevice = 17;
            if (NativeMethods.MoveFileEx(from, to, WriteThrough | (overwrite ? ReplaceExisting : 0)))
            {
                return true;
            }
            int error = Marshal.GetLastWin32Error();
            if (error == NotSameDevice)
            {
                return false;
            }
            string message = new System.ComponentModel.Win32Exception(error).Message;
            throw new HostException(error == 5 ? "access-denied" : error == 112 ? "disk-full" : "io-error", message);
        }

        // --- エクスプローラーでの表示 ---

        static Dictionary<string, object> Show(string path)
        {
            if (string.IsNullOrEmpty(path) || !IsAbsolute(path))
            {
                throw new HostException("invalid-path", path);
            }
            if (!File.Exists(path))
            {
                throw new HostException("not-found", path);
            }
            NativeMethods.AllowSetForegroundWindow(-1); // エクスプローラーが前面に出られるようにする
            IntPtr item = NativeMethods.ILCreateFromPath(Path.GetFullPath(path));
            if (item == IntPtr.Zero)
            {
                throw new HostException("not-found", path);
            }
            try
            {
                Marshal.ThrowExceptionForHR(NativeMethods.SHOpenFolderAndSelectItems(item, 0, null, 0));
            }
            finally
            {
                NativeMethods.ILFree(item);
            }
            return new Dictionary<string, object>();
        }
    }

    static class NativeMethods
    {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool MoveFileEx(string from, string to, int flags);

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        public static extern IntPtr ILCreateFromPath(string path);

        [DllImport("shell32.dll")]
        public static extern void ILFree(IntPtr item);

        [DllImport("shell32.dll")]
        public static extern int SHOpenFolderAndSelectItems(IntPtr folder, uint count, IntPtr[] items, uint flags);

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        public static extern int SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool AllowSetForegroundWindow(int processId);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetForegroundWindow(IntPtr window);
    }

    // エクスプローラーと同じ見た目のフォルダ選択の画面（FolderBrowserDialog は古い見た目で使いにくいため）
    static class FolderDialog
    {
        const uint PickFolders = 0x20;
        const uint ForceFileSystem = 0x40;
        const uint FileSystemPath = 0x80058000;
        const int Cancelled = unchecked((int)0x800704C7);

        // 選ばれたフォルダのパスを返す。選ばずに閉じたら null
        public static string Show(string title, string initial)
        {
            Application.EnableVisualStyles();
            // ブラウザのウィンドウの後ろに隠れないよう、見えない最前面のウィンドウを親にする
            using (Form owner = new Form())
            {
                owner.FormBorderStyle = FormBorderStyle.None;
                owner.StartPosition = FormStartPosition.CenterScreen;
                owner.Size = new Size(1, 1);
                owner.Opacity = 0;
                owner.ShowInTaskbar = false;
                owner.TopMost = true;
                owner.Show();
                NativeMethods.SetForegroundWindow(owner.Handle);

                IFileDialog dialog = (IFileDialog)new FileOpenDialog();
                try
                {
                    uint options;
                    dialog.GetOptions(out options);
                    dialog.SetOptions(options | PickFolders | ForceFileSystem);
                    if (!string.IsNullOrEmpty(title))
                    {
                        dialog.SetTitle(title);
                    }
                    Guid iid = typeof(IShellItem).GUID;
                    IShellItem folder;
                    if (!string.IsNullOrEmpty(initial) && NativeMethods.SHCreateItemFromParsingName(initial, IntPtr.Zero, ref iid, out folder) == 0)
                    {
                        dialog.SetFolder(folder);
                    }
                    int result = dialog.Show(owner.Handle);
                    if (result == Cancelled)
                    {
                        return null;
                    }
                    Marshal.ThrowExceptionForHR(result);
                    IShellItem item;
                    dialog.GetResult(out item);
                    string path;
                    item.GetDisplayName(FileSystemPath, out path);
                    return path;
                }
                finally
                {
                    Marshal.ReleaseComObject(dialog);
                }
            }
        }
    }

    [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
    class FileOpenDialog
    {
    }

    // 使わないメソッドも、並び順（vtable）を合わせるために宣言が要る
    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileDialog
    {
        [PreserveSig]
        int Show(IntPtr owner);
        void SetFileTypes(uint count, IntPtr types);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem folder);
        void SetFolder(IShellItem folder);
        void GetFolder(out IShellItem folder);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void GetResult(out IShellItem item);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem
    {
        void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint form, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    }
}
