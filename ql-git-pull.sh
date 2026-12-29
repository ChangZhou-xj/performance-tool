#!/usr/bin/env sh
# ql-git-pull.sh
# Pull (reset) a branch (default: master) for a target repo or all git repos under a directory.
# Usage:
#   ql-git-pull.sh [REPO_PATH] [BRANCH]
# Examples:
#   ql-git-pull.sh /ql/data/scripts master       # pull master for a git repo or scan subdirs
#   DRY_RUN=true ql-git-pull.sh . master         # dry-run on current repo

# 注意：不要使用 set -e / set -u 或 trap ... EXIT，也不要在被 source 时 exit。
# 青龙 otask.sh 通过 `source` 方式执行 .sh 任务，set -e、EXIT trap 或 exit 会直接作用在
# otask.sh 的函数栈上，导致 pop_var_context: head of shell_variables not a function context、
# 任务状态无法收尾或上下文栈损坏。

if ( return 0 2>/dev/null ); then
  QL_GIT_PULL_SOURCED=1
else
  QL_GIT_PULL_SOURCED=0
fi

export GIT_TERMINAL_PROMPT=0
export GIT_PAGER=cat
# 连接低速/卡死时快速失败（默认 30 秒），避免失效代理拖满整个 300s 超时
export GIT_HTTP_LOW_SPEED_LIMIT="${GIT_HTTP_LOW_SPEED_LIMIT:-1000}"
export GIT_HTTP_LOW_SPEED_TIME="${GIT_HTTP_LOW_SPEED_TIME:-30}"

ts() {
  date '+%Y-%m-%d %H:%M:%S'
}

write_log_line() {
  local line="$1"
  printf '%s\n' "$line"
  if [ -n "${QL_GP_LOG_FILE:-}" ]; then
    printf '%s\n' "$line" >> "$QL_GP_LOG_FILE" 2>/dev/null || true
  fi
}

log_info() { write_log_line "[$(ts)] [INFO] $*"; }
log_warn() { write_log_line "[$(ts)] [WARN] $*"; }
log_error() { write_log_line "[$(ts)] [ERROR] $*"; }
log_cmd_output() { write_log_line "[$(ts)] [CMD] $*"; }

run_cmd() {
  local desc="$1"
  local tmp_file status line
  shift
  tmp_file="${TMPDIR:-/tmp}/ql-git-pull.$$.$(date +%s).log"

  log_info "${desc}"
  # 退出码必须在命令执行后立即捕获，不能用 `if ... fi`（无 else）的返回值
  if command -v timeout >/dev/null 2>&1; then
    log_info "  -> timeout: ${CMD_TIMEOUT:-300}s"
    timeout "${CMD_TIMEOUT:-300}" "$@" >"$tmp_file" 2>&1
    status="$?"
    while IFS= read -r line || [ -n "$line" ]; do
      log_cmd_output "$line"
    done < "$tmp_file"
    command rm -f "$tmp_file"
    if [ "$status" -eq 124 ]; then
      log_error "命令执行超时(${CMD_TIMEOUT:-300}s): ${desc}"
    fi
    return "$status"
  fi

  "$@" >"$tmp_file" 2>&1
  status="$?"
  while IFS= read -r line || [ -n "$line" ]; do
    log_cmd_output "$line"
  done < "$tmp_file"
  command rm -f "$tmp_file"
  return "$status"
}

normalize_args() {
  local arg1 arg2
  while [ "$#" -gt 0 ]; do
    case "$1" in
      now|*.sh)
        if [ -n "$IGNORED_ARGS" ]; then
          IGNORED_ARGS="${IGNORED_ARGS}, $1"
        else
          IGNORED_ARGS="$1"
        fi
        shift
        ;;
      *)
        break
        ;;
    esac
  done

  arg1="${1:-}"
  arg2="${2:-}"

  if [ -n "$arg2" ]; then
    REPO_PATH="$arg1"
    BRANCH="$arg2"
    return 0
  fi

  if [ -n "$arg1" ]; then
    if [ -d "$arg1" ]; then
      REPO_PATH="$arg1"
      BRANCH="$DEFAULT_BRANCH"
      return 0
    fi

    case "$arg1" in
      /*|./*|../*|*/*)
        REPO_PATH="$arg1"
        BRANCH="$DEFAULT_BRANCH"
        ;;
      *)
        REPO_PATH="$DEFAULT_REPO_PATH"
        BRANCH="$arg1"
        ;;
    esac
    return 0
  fi

  REPO_PATH="$DEFAULT_REPO_PATH"
  BRANCH="$DEFAULT_BRANCH"
}

# 从 origin 地址提取规范 GitHub HTTPS 地址：
# 兼容 https://ghfast.top/https://github.com/owner/repo/ 这类嵌套代理地址，以及 git@github.com:owner/repo.git
canonical_github_url() {
  local url="${1:-}" path_part owner rest repo
  case "$url" in
    *github.com/*) path_part="${url#*github.com/}" ;;
    *github.com:*) path_part="${url#*github.com:}" ;;
    *) printf ''; return 0 ;;
  esac
  path_part="${path_part%%\?*}"
  path_part="${path_part%%#*}"
  case "$path_part" in
    */*) ;;
    *) printf ''; return 0 ;;
  esac
  owner="${path_part%%/*}"
  rest="${path_part#*/}"
  repo="${rest%%/*}"
  repo="${repo%.git}"
  if [ -n "$owner" ] && [ -n "$repo" ]; then
    printf 'https://github.com/%s/%s.git' "$owner" "$repo"
  fi
}

# 输出候选拉取地址（每行一个，去重）：
# 1) 显式配置的 GITHUB_PROXY 前缀（空格或逗号分隔）+ 规范地址
# 2) origin 直连 GitHub 时优先 origin；origin 是第三方代理（如 ghfast.top）时优先直连 GitHub
# 3) 其余候选兜底
fetch_candidates() {
  local origin_url="$1" canonical="$2" candidates p proxies builtin_mirrors
  candidates=""
  # 内置兜底镜像（可通过 BUILTIN_MIRRORS 环境变量覆盖，设为空字符串可关闭）
  builtin_mirrors="${BUILTIN_MIRRORS-https://ghproxy.net/}"

  if [ -n "${GITHUB_PROXY:-}" ] && [ -n "$canonical" ]; then
    proxies=$(printf '%s' "$GITHUB_PROXY" | tr ',' ' ')
    for p in $proxies; do
      candidates="${candidates}${p}${canonical}
"
    done
  fi

  case "$origin_url" in
    https://github.com/*|http://github.com/*|git@github.com:*|ssh://git@github.com/*)
      candidates="${candidates}${origin_url}
${canonical}
"
      ;;
    *)
      # origin 是 ghfast.top 等第三方代理地址时，优先尝试直连 GitHub，失效代理放最后
      if [ -n "$canonical" ]; then
        candidates="${candidates}${canonical}
"
      fi
      ;;
  esac

  if [ -n "$canonical" ]; then
    for p in $builtin_mirrors; do
      candidates="${candidates}${p}${canonical}
"
    done
  fi

  candidates="${candidates}${origin_url}
"
  printf '%s' "$candidates" | awk 'NF && !seen[$0]++'
}

fetch_with_fallback() {
  local branch="$1" origin_url canonical candidates candidate_count url
  origin_url="$(git config --get remote.origin.url || true)"
  canonical="$(canonical_github_url "$origin_url")"

  candidates="$(fetch_candidates "$origin_url" "$canonical")"
  if [ -z "$candidates" ]; then
    log_error "  -> 未找到可用的 origin 拉取地址"
    return 1
  fi

  candidate_count="$(printf '%s\n' "$candidates" | wc -l | tr -d ' ')"
  if [ "$candidate_count" = "1" ] && [ "$candidates" = "$origin_url" ]; then
    run_cmd "  -> fetching origin/${branch}" git fetch origin "$branch"
    return "$?"
  fi

  while IFS= read -r url || [ -n "$url" ]; do
    [ -n "$url" ] || continue
    if [ "$url" = "$origin_url" ]; then
      if run_cmd "  -> fetching origin/${branch} (${url})" git fetch origin "$branch"; then
        return 0
      fi
    else
      # 显式 URL fetch 同步更新 refs/remotes/origin/<branch>，保证后续 reset --hard origin/<branch> 可用
      if run_cmd "  -> fetching ${url} ${branch} (fallback)" git fetch "$url" "${branch}:refs/remotes/origin/${branch}"; then
        # 若 origin 当前是失效的第三方代理地址（非 github.com 直连），恢复为干净的 GitHub 直连地址，
        # 避免后续其他任务直接使用 origin 时再次踩到失效代理；镜像地址本身不写入 origin 配置。
        case "$origin_url" in
          https://github.com/*|http://github.com/*|git@github.com:*|ssh://git@github.com/*) ;;
          *)
            if [ -n "$canonical" ] && git remote set-url origin "$canonical" 2>/dev/null; then
              log_warn "  -> 已将 origin 地址由 ${origin_url} 修正为 ${canonical}"
            fi
            ;;
        esac
        return 0
      fi
    fi
    log_warn "  -> 地址拉取失败，尝试下一个候选地址"
  done <<EOF
$candidates
EOF

  return 1
}

action_pull() {
  local dir="$1" current_dir
  log_info "---- processing: $dir"
  if [ ! -d "$dir/.git" ]; then
    log_warn "  -> no .git in $dir, skipping"
    return 0
  fi

  current_dir="$(pwd)"
  if ! cd "$dir"; then
    return 1
  fi

  if ! git remote | grep -q '^origin$'; then
    log_warn "  -> no 'origin' remote in $dir, skipping"
    cd "$current_dir" || true
    return 0
  fi

  if ! fetch_with_fallback "$BRANCH"; then
    log_error "  -> git fetch failed"
    cd "$current_dir" || true
    return 1
  fi

  if [ "${DRY_RUN:-false}" = "true" ]; then
    run_cmd "  -> DRY_RUN: showing commits HEAD..origin/${BRANCH}" git --no-pager log --oneline --decorate --pretty=format:%h\ %ad\ %s --date=short HEAD..origin/"${BRANCH}" || true
    cd "$current_dir" || true
    return 0
  fi

  if git rev-parse --verify "${BRANCH}" >/dev/null 2>&1; then
    run_cmd "  -> switching to local branch ${BRANCH}" git checkout "${BRANCH}" || run_cmd "  -> fallback switch ${BRANCH}" git switch "${BRANCH}"
  else
    run_cmd "  -> creating local branch ${BRANCH} from origin/${BRANCH}" git checkout -B "${BRANCH}" origin/"${BRANCH}" || run_cmd "  -> fallback create local branch ${BRANCH}" git checkout -b "${BRANCH}"
  fi

  if ! run_cmd "  -> resetting to origin/${BRANCH}" git reset --hard origin/"${BRANCH}"; then
    log_error "  -> reset failed"
    cd "$current_dir" || true
    return 1
  fi
  cd "$current_dir" || true
  log_info "  -> done: $dir"
  return 0
}

main() {
  local script_dir log_dir failed found repo_dir d self_src
  # 被 source 时 $0 是宿主脚本路径，优先取 BASH_SOURCE[0] 定位脚本自身目录
  self_src="$0"
  if [ -n "${BASH_SOURCE+x}" ]; then
    eval 'self_src="${BASH_SOURCE[0]:-$self_src}"' 2>/dev/null || true
  fi
  script_dir="$(cd "$(dirname "$self_src")" && pwd)"
  DEFAULT_REPO_PATH="/ql/data/scripts"
  DEFAULT_BRANCH="master"
  DRY_RUN="${DRY_RUN:-false}"
  CMD_TIMEOUT="${CMD_TIMEOUT:-300}"
  GITHUB_PROXY="${GITHUB_PROXY:-}"

  log_dir="${script_dir}/data"
  mkdir -p "${log_dir}" 2>/dev/null || log_dir="${TMPDIR:-/tmp}"
  QL_GP_LOG_FILE="${log_dir}/ql-git-pull-$(date +%Y%m%d_%H%M%S).log"
  RAW_ARGS="$*"
  IGNORED_ARGS=""
  REPO_PATH=""
  BRANCH=""

  normalize_args "$@"

  log_info "ql-git-pull 启动"
  log_info "script dir: ${script_dir}"
  log_info "raw args: ${RAW_ARGS:-<empty>}"
  if [ -n "$IGNORED_ARGS" ]; then
    log_info "ignored ql args: ${IGNORED_ARGS}"
  fi
  log_info "target path: ${REPO_PATH}"
  log_info "branch: ${BRANCH}"
  log_info "dry run: ${DRY_RUN}"
  log_info "cmd timeout: ${CMD_TIMEOUT}s"
  log_info "log file: ${QL_GP_LOG_FILE}"

  if [ ! -d "${REPO_PATH}" ]; then
    log_warn "target path '${REPO_PATH}' not found, fallback to script dir: ${script_dir}"
    REPO_PATH="${script_dir}"
  fi

  if [ -d "${REPO_PATH}/.git" ]; then
    if action_pull "${REPO_PATH}"; then
      log_info "all done"
      return 0
    fi
    log_error "脚本执行失败"
    return 1
  fi

  found=0
  failed=0
  for d in "${REPO_PATH}"/*/; do
    [ -d "$d" ] || continue
    repo_dir="${d%/}"
    if [ -d "${repo_dir}/.git" ]; then
      found=1
      action_pull "${repo_dir}" || failed=1
    fi
  done

  if [ "$found" -eq 0 ]; then
    log_error "no git repositories found under ${REPO_PATH}"
    return 1
  fi

  if [ "$failed" -ne 0 ]; then
    log_error "脚本执行失败，部分仓库拉取失败"
    return 1
  fi

  log_info "all done"
  return 0
}

main "$@"
EXIT_CODE="$?"

if [ "$QL_GIT_PULL_SOURCED" = "1" ]; then
  return "$EXIT_CODE"
fi
exit "$EXIT_CODE"
