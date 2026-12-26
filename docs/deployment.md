# DevFlow 单实例部署与恢复

适用于一台装有 Docker Engine 和 Compose v2 的主机。以下命令从仓库根目录执行，带变量和重定向的示例使用 Bash。默认只把端口发布到宿主机回环地址，服务在容器内以 `node` 用户运行。

## 1. 本机启动

```sh
docker compose up -d --build --wait
docker compose ps
curl -fsS http://127.0.0.1:4721/api/health
```

打开 [DevFlow](http://127.0.0.1:4721/)。在没有配置 API Key 和模型档案的全新环境中，默认流程使用演示文本。Compose 自动读取项目下的 `.env` 和当前进程环境变量。如果已有真实配置，请使用干净的工作副本和独立的 Compose 项目名，避免误用现有数据卷和密钥。需要快速验证失败恢复时，使用[本地 stub 测试](p3.6-acceptance.md)，无需配置供应商。

容器监听 `0.0.0.0:4721`，宿主机默认映射 `127.0.0.1:4721`。端口冲突时用 `DEVFLOW_PORT=14721 docker compose up -d --wait`，随后将访问地址和检查命令中的端口改为 14721。生产镜像未安装 Bubblewrap 和 Chromium，默认不执行生成的代码。

## 2. 登录和访问范围

共享演示请先设置专用账号。在仓库外准备仅部署账号可读的配置文件，限制权限，避免记录在命令历史、截图和日志里。设置以下变量。

| 变量 | 作用 |
| --- | --- |
| `DEVFLOW_BIND=127.0.0.1` | 保留回环绑定 |
| `DEVFLOW_AUTH_REQUIRED=1` | 启用登录 |
| `DEVFLOW_AUTH_USER`、`DEVFLOW_AUTH_PASSWORD` | 首个账号与独立强密码，需同时提供 |
| `DEVFLOW_AUTH_USERS` | 可选，额外账号到密码的 JSON 对象，账号名须唯一 |
| `DEVFLOW_LOG_RUNS=1` | 可选，在标准输出记录每次执行的终态、耗时和用量 |
| `OPENAI_API_KEY`、`OPENAI_MODEL`、`OPENAI_BASE_URL` | 可选，容器级默认模型，所有能使用默认模型的账号共享这份调用额度。仅需演示时留空 |

下例使用 `$HOME/.config/devflow/service.env` 和固定项目名。以下各节沿用同一 shell 的 `dc` 函数。启动前检查当前 shell 是否已有同名变量，宿主机环境变量优先于配置文件。不要公开 `docker compose config` 或容器环境详情。

```sh
dc() { docker compose --env-file "$HOME/.config/devflow/service.env" -p devflow-demo "$@"; }
dc up -d --build --wait
dc ps
curl -fsS http://127.0.0.1:4721/api/health
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4721/api/metrics
```

启用登录后，最后一条命令应输出 401。登录后在同一个浏览器打开 [指标接口](http://127.0.0.1:4721/api/metrics)。旧版无归属的模型、草稿和运行记录会在开启鉴权后归给首个配置用户，切换前先备份。

浏览器通过局域网 IP 直接请求 API 时，Host 检查会拒绝请求。远程演示建议保留回环绑定，在访问端使用 `ssh -N -L 14721:127.0.0.1:4721 user@host`，将 `user@host` 换成授权的 SSH 目标，然后访问 `http://127.0.0.1:14721/`。本轮仅验收本机回环路径，未验证公网入口。

## 3. 运行检查

- `/api/health` 返回 200、`status=ok`、`database=ok` 和实际版本。容器未就绪时检查 `dc ps` 和 `dc logs --tail 50 devflow`，确认登录配置完整、数据目录可写、没有另一个服务持有独占锁。
- `/api/metrics` 按账号累计请求、成功保存、失败、繁忙拒绝和已知用量。RSS 为进程共享数据。进程重启后计数清空，历史用量继续累计。详见[字段与分位数口径](p3.5-acceptance.md)。
- 一个数据卷只挂载一个运行中的 DevFlow 实例，所有账号共享一个 Run 执行位置。繁忙时新提交返回 409。工作流内仍可并行执行节点。[分档压测](p3.4-acceptance.md)说明了成功与拒绝时延的差别。
- 命名卷 `devflow-data` 挂载在 `/var/lib/devflow`。Compose 项目名决定实际卷名，更换项目名后默认会得到新卷。`dc down` 保留数据卷。日常停服请勿使用 `down -v`。

## 4. 停服备份、恢复和回退

等待运行结束，记录当前提交与镜像版本，保留部署配置。下面的命令将完整数据目录归档到仓库外，包含 SQLite、检查点、会话和隐藏的模型加密文件。归档需要与密钥同等保护。不要把它上传到版本库。

```sh
umask 077
mkdir -p "$HOME/devflow-backups"
backup="$HOME/devflow-backups/data-$(date +%Y%m%d-%H%M%S).tar"
dc stop &&
  dc run --rm -T --no-deps devflow tar -C /var/lib/devflow -cf - . > "$backup" &&
  tar -tf "$backup" | grep -q 'devflow.sqlite' &&
  dc up -d --wait
```

恢复时选择与备份相同的应用版本，在全新项目和空卷演练。下面沿用上面的 `backup` 变量。确认演练端口未占用，原服务保持隔离，切勿把归档直接覆盖到运行中的目录。

```sh
restore_project="devflow-restore-$(date +%Y%m%d%H%M%S)"
restore_dc() { DEVFLOW_PORT=14721 docker compose --env-file "$HOME/.config/devflow/service.env" -p "$restore_project" "$@"; }
restore_dc build &&
  restore_dc run --rm -T --no-deps devflow tar -C /var/lib/devflow -xf - < "$backup" &&
  restore_dc up -d --wait &&
  curl -fsS http://127.0.0.1:14721/api/health
```

使用原账号登录，核对草稿、运行历史、检查点和模型列表。验证后用 `restore_dc down` 停止演练实例并保留其卷。升级前先做冷备份，更新到目标提交后执行 `dc up -d --build --wait`。需要回退时先停新版，切回原提交，用升级前备份恢复到新卷并验证，再切换访问入口。恢复点之后的改动不会自动合并。
