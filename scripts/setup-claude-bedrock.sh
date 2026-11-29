#!/usr/bin/env bash
# Claude Code の Bedrock 利用設定を .claude/settings.local.json に書き込む。
#
# 処理:
#   1. aws login でコンソールログイン
#   2. Owner タグが claudestudy のアプリケーション推論プロファイルの ARN を取得
#   3. .claude/settings.local.json の env に CLAUDE_CODE_USE_BEDROCK=1 と
#      ANTHROPIC_MODEL=<ARN> を設定（既存の他の設定は保持）
#
# 前提: aws CLI (v2) と jq が利用できること。

set -euo pipefail

OWNER_TAG_KEY="Owner"
OWNER_TAG_VALUE="claudestudy"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SETTINGS_FILE="${REPO_ROOT}/.claude/settings.local.json"

for cmd in aws jq; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "error: ${cmd} が見つかりません" >&2
    exit 1
  fi
done

# 1. コンソールログイン
echo "==> aws login を実行します"
aws login

# 2. Owner タグで推論プロファイルを絞り込む
echo "==> アプリケーション推論プロファイルを検索します (${OWNER_TAG_KEY}=${OWNER_TAG_VALUE})"
mapfile -t profile_arns < <(
  aws bedrock list-inference-profiles \
    --type-equals APPLICATION \
    --query 'inferenceProfileSummaries[].inferenceProfileArn' \
    --output text | tr '\t' '\n' | sed '/^$/d'
)

matched_arns=()
for arn in "${profile_arns[@]}"; do
  owner="$(aws bedrock list-tags-for-resource \
    --resource-arn "${arn}" \
    --query "tags[?key=='${OWNER_TAG_KEY}'].value | [0]" \
    --output text)"
  if [[ "${owner}" == "${OWNER_TAG_VALUE}" ]]; then
    matched_arns+=("${arn}")
  fi
done

if [[ "${#matched_arns[@]}" -eq 0 ]]; then
  echo "error: ${OWNER_TAG_KEY}=${OWNER_TAG_VALUE} のアプリケーション推論プロファイルが見つかりません" >&2
  exit 1
fi
if [[ "${#matched_arns[@]}" -gt 1 ]]; then
  echo "error: 該当する推論プロファイルが複数あります。1つに絞ってください:" >&2
  printf '  %s\n' "${matched_arns[@]}" >&2
  exit 1
fi
profile_arn="${matched_arns[0]}"
echo "    ${profile_arn}"

# 3. settings.local.json の env を更新（既存キーは保持）
mkdir -p "$(dirname "${SETTINGS_FILE}")"
if [[ -f "${SETTINGS_FILE}" ]]; then
  current="$(cat "${SETTINGS_FILE}")"
else
  current='{}'
fi

tmp_file="$(mktemp)"
trap 'rm -f "${tmp_file}"' EXIT
printf '%s\n' "${current}" | jq \
  --arg model "${profile_arn}" \
  '.env = ((.env // {}) + {"CLAUDE_CODE_USE_BEDROCK": "1", "ANTHROPIC_MODEL": $model})' \
  > "${tmp_file}"
mv "${tmp_file}" "${SETTINGS_FILE}"

echo "==> ${SETTINGS_FILE} を更新しました"
