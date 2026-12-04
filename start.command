#!/bin/bash
# 더블클릭하면 서버가 켜져요. (터미널에서: node server.js)
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  Node.js가 설치되어 있지 않아요."
  echo "  https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요."
  echo ""
  read -n 1 -s -r -p "  아무 키나 누르면 닫혀요"
  exit 1
fi
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  echo "  처음 실행이거나 필요한 부품이 바뀌어서 필요한 파일을 설치하는 중이에요..."
  npm install --omit=dev || exit 1
fi
node server.js
