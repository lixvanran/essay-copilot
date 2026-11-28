#!/usr/bin/env bash
#
# 一键推送 release 到 GitHub（含推完的远端校验）
#
# 用法：
#   ./scripts/push-release.sh            # 推 main + 全部 tag
#   ./scripts/push-release.sh --dry-run  # 只检查，不推
#
# 凭据：走 GIT_ASKPASS 读环境变量 GITHUB_TOKEN_LIXVANRAN
#   —— token 不进 URL / 命令行 / 进程列表 / 日志
#
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"

DRY_RUN=0
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=1

echo "=== 检查凭据 ==="
if [[ -z "${GITHUB_TOKEN_LIXVANRAN:-}" ]]; then
  echo "✗ GITHUB_TOKEN_LIXVANRAN 未设置"
  exit 1
fi

# 用 API 验证 token（而不是等 push 报「Invalid username or token」）
USER_JSON="$(curl -s --max-time 20 -H "Authorization: Bearer ${GITHUB_TOKEN_LIXVANRAN}" https://api.github.com/user || true)"
if ! printf '%s' "$USER_JSON" | grep -q '"login"'; then
  echo "✗ token 无效：$(printf '%s' "$USER_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("message","?"))' 2>/dev/null || echo '未知错误')"
  echo "  → 去 https://github.com/settings/tokens 新建 PAT（scope: repo），"
  echo "    然后执行：secret update GITHUB_TOKEN_LIXVANRAN --value=<新 token>"
  exit 1
fi
LOGIN="$(printf '%s' "$USER_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["login"])')"
echo "✓ token 有效（用户：$LOGIN）"

# askpass 助手（临时，脚本结束即删）
ASKPASS="$ROOT/.git-askpass.sh"
cleanup() { rm -f "$ASKPASS"; }
trap cleanup EXIT
cat > "$ASKPASS" <<'EOF'
#!/bin/sh
case "$1" in
  *Username*) echo "x-access-token" ;;
  *) echo "${GITHUB_TOKEN_LIXVANRAN}" ;;
esac
EOF
chmod 700 "$ASKPASS"

export GIT_ASKPASS="$ASKPASS"
export GIT_TERMINAL_PROMPT=0
# 沙箱到 github.com 的 TLS 1.3 握手不稳 ⇒ 强制 TLS 1.2 + HTTP/1.1
git config http.sslVersion tlsv1.2
git config http.version HTTP/1.1

echo "=== 本地状态 ==="
echo "  HEAD: $(git rev-parse --short HEAD)"
echo "  待推 commit: $(git rev-list --count origin/main..HEAD 2>/dev/null || echo '?')"

if [[ "$DRY_RUN" == "1" ]]; then
  echo "=== dry-run：不实际推送 ==="
  git log --oneline origin/main..HEAD
  exit 0
fi

echo "=== 推送 main ==="

# ★ 已知错误的**确定性**处理（2026-11-28 实测踩到）
#   GitHub 对「改 workflow 文件」的推送强制要求 PAT 带 `workflow` scope，
#   而这个要求**推任何 ref 都会触发**（因为 push 会带上全部祖先历史）。
#   ⇒ 这类错误重试 5 次纯属浪费，必须**识别出来直接停止**并给出指引。
detect_fatal() {
  local out="$1"
  if grep -q "without .*workflow.* scope" <<<"$out"; then
    cat <<'EOF'
✗ token 缺少 `workflow` scope —— 这是**确定性失败**，重试无用。

  原因：本次推送的历史里包含对 `.github/workflows/ci.yml` 的修改
        （v0.7.0 的 `aafab46` 与 v0.8.0 的 `7415d53`）。
        GitHub 规定：PAT 若要创建或更新 workflow 文件，必须额外勾选 `workflow` scope。
        且该限制对**任何 ref 都生效**（推 tag 也会带上祖先历史）。

  解决（一次性，约 2 分钟）：
    1. 打开 https://github.com/settings/tokens → Generate new token (classic)
    2. Scope 同时勾选 **repo** 和 **workflow**
    3. Expiration 选 **No expiration**（你现在有 2FA，已解锁该选项）
    4. 复制新 token，然后：
         secret update GITHUB_TOKEN_LIXVANRAN --value=ghp_新token
       或直接告诉助手，由助手存入（不进 URL / 命令行 / 日志）

  不想重建 token？→ 用已备好的 bundle 自行推送：
    git clone essay-copilot-v0.8.0.bundle essay-copilot
    cd essay-copilot && git push origin main --tags
EOF
    return 0
  fi
  return 1
}

PUSH_OK=0
LAST_OUT=""
for i in 1 2 3 4 5; do
  # ⚠️ 注意：不能用 `git push | tail` —— 管道的退出码是 tail 的，会假绿
  LAST_OUT="$(git push origin main 2>&1)" && { PUSH_OK=1; break; }
  if detect_fatal "$LAST_OUT"; then exit 1; fi
  echo "  重试 $i/5 …"; sleep 5
done
[[ "$PUSH_OK" == "1" ]] || { echo "✗ main 推送失败："; echo "$LAST_OUT" | tail -5; exit 1; }

echo "=== 推送 tags ==="
for t in $(git tag --sort=-creatordate | head -3); do
  T_OUT="$(git push origin "refs/tags/$t" 2>&1)" && { echo "  ✓ $t"; continue; }
  if detect_fatal "$T_OUT"; then exit 1; fi
  echo "  ⚠️ $t 推送失败（可稍后单独重试）"
  echo "$T_OUT" | tail -2
done

echo "=== 远端校验（不信任 push 的输出，直接查 API）==="
REMOTE_SHA="$(curl -s --max-time 20 -H "Authorization: Bearer ${GITHUB_TOKEN_LIXVANRAN}" \
  "https://api.github.com/repos/lixvanran/essay-copilot/git/ref/heads/main" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["object"]["sha"])')"
LOCAL_SHA="$(git rev-parse HEAD)"
echo "  remote: ${REMOTE_SHA:0:10}"
echo "  local : ${LOCAL_SHA:0:10}"
if [[ "$REMOTE_SHA" != "$LOCAL_SHA" ]]; then
  echo "✗ 远端 SHA 与本地不一致 —— 推送未真正生效"
  exit 1
fi
echo "✓ 远端 main 已确认更新"

echo "=== 远端 tags ==="
# ⚠️ 之前这里用 f-string 拼转义引号 → Python 语法错误 → **推送成功了却返回失败码**
#    （会让人以为没推上去而重试）—— 改用简单格式化，不用 f-string 转义。
curl -s --max-time 20 -H "Authorization: Bearer ${GITHUB_TOKEN_LIXVANRAN}" \
  "https://api.github.com/repos/lixvanran/essay-copilot/tags" \
  | python3 -c '
import json, sys
for t in json.load(sys.stdin):
    print("  " + t["name"] + "  " + t["commit"]["sha"][:10])
'

echo "✓ 推送完成"
