#!/usr/bin/env bash
set -euo pipefail

# Wrapper
BASEDIR=$(cd `dirname $0`;pwd)
pushd "${BASEDIR}" >/dev/null

# Cleanup on exit: remove the temporary directory and restore the working directory
cleanup() {
  rm -rf "${TMP_DIR:-}"
  popd >/dev/null
}
trap cleanup EXIT

# Feature Environment
TARGET_USER="${_REMOTE_USER:-vscode}"
TARGET_USER_HOME="${_REMOTE_USER_HOME:-/home/${TARGET_USER}}"

# Feature Options
UV_VERSION="${UVVERSION:-0.13.10}"
UV_CHECKSUM="${UVCHECKSUM:-bf65ac1a0af10f92c522d91ac096c7c0a39657647b155577e7836c2cbbb4526c}"
UV_ARCH="x86_64-unknown-linux-gnu"
UV_PYTHON_INSTALL_DIR="${UV_PYTHON_INSTALL_DIR:-${TARGET_USER_HOME}/.local/share/uv/python}"
PYTHON_VERSION="${PYTHONVERSION:-3.15}"
AGENT_VENV="${TARGET_USER_HOME}/.venvs/agent"

# Temporary Directory
TMP_DIR="$(runuser -u ${TARGET_USER} -- mktemp -d)"

source /usr/local/share/entrypoint.mod/functions


# Install additional packages
/opt/setup-tools/install-apt-packages.sh jq


# AWS CLI
echo "Install AWS CLI"
/opt/setup-tools/install-awscli.sh
enable-entrypoint-module awscli-store.sh
command -v aws
aws --version
echo "Done!"
echo "----------"


# Claude Code
echo "Install Claude Code CLI"
CLAUDE_INSTALLER="${TMP_DIR}/claude-install.sh"
curl -fsSL https://claude.ai/install.sh --output "${TMP_DIR}/claude-install.sh"
runuser -u "${TARGET_USER}" -- bash "${TMP_DIR}/claude-install.sh"
rm -rf "${TARGET_USER_HOME}/.claude"
cp ./claude-store.sh /usr/local/share/entrypoint.d/
echo "Done!"
echo "----------"


## UV
echo "Install UV"
curl -LsSf "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${UV_ARCH}.tar.gz" --output "${TMP_DIR}/uv.tar.gz"
echo "${UV_CHECKSUM}  ${TMP_DIR}/uv.tar.gz" | sha256sum --check --strict -
tar -xzf "${TMP_DIR}/uv.tar.gz" -C "${TMP_DIR}"
install -m 0755 "${TMP_DIR}/uv-${UV_ARCH}/uv" "${TMP_DIR}/uv-${UV_ARCH}/uvx" /usr/local/bin/
command -v uv
uv --version
echo "Done!"
echo "----------"


# Python (AI agent environment)
# Python runtime and venv live under the target user's home so they are discarded with the container.
# UV_PYTHON_INSTALL_DIR matches the ENV line in Containerfile; sudo resets the environment, so the default is set here.
echo "Install Python ${PYTHON_VERSION} and create AI agent venv"
runuser -u "${TARGET_USER}" -- env UV_PYTHON_INSTALL_DIR="${UV_PYTHON_INSTALL_DIR}" uv python install "${PYTHON_VERSION}"
runuser -u "${TARGET_USER}" -- env UV_PYTHON_INSTALL_DIR="${UV_PYTHON_INSTALL_DIR}" uv venv --python "${PYTHON_VERSION}" "${AGENT_VENV}"
runuser -u "${TARGET_USER}" -- uv cache clean
echo "Done!"
echo "----------"
