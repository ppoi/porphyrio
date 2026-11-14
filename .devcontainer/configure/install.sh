#!/bin/bash

set -e

BASEDIR=$(cd `dirname $0`;pwd)

sudo /opt/setup-tools/install-apt-packages.sh

source /usr/local/share/entrypoint.mod/functions
enable-entrypoint-module awscli-store.sh
sudo cp ${BASEDIR}/claude-store.sh /usr/local/share/entrypoint.d/

echo "Install Claude Code CLI"
curl -fsSL https://claude.ai/install.sh | bash -
rm -rf /home/vscode/.claude

echo "Install UV"
curl -LsSf https://astral.sh/uv/install.sh | bash -