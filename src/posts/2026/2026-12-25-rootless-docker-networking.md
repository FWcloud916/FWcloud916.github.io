---
title: Rootless Docker 網路實戰：80/443 綁不住、來源 IP 不見、連接埠連不到
date: 2026-12-25
tags:
  - Docker
  - security
  - devops
description: 在 Ubuntu 24.04 與 Docker 29.10 實測 Rootless Docker 的對外連線，說明綁定 80/443 的三種做法、保留真實來源 IP 的設定，以及 internal 網路與 ufw 的影響，並附上依序排查的指令。
---

> **查核資訊：** 本文於 2026-12-25 查核 Docker 與 RootlessKit 官方文件，並在 Ubuntu 24.04（kernel 6.8）、Docker Engine 29.10.2、RootlessKit 3.4.0+dev、slirp4netns 1.2.1 的測試 VM 實測。網路驅動、預設值與錯誤訊息會隨版本改變，修改正式主機前請先核對自己的版本。

容器狀態是 `Up`，從容器內測試也正常，外面卻連不到。另一種情況是連得到，但 access log 裡每個訪客的 IP 都是 `172.17.0.1`。

遇到這兩種情況，不一定是應用程式壞掉。簡單來說，Rootless Docker 的流量會多經過一層 RootlessKit，很多一般 Docker 的網路經驗因此不能直接套用。

這篇處理四個問題：

- 80/443 為什麼綁不住；
- 來源 IP 為什麼變成 Docker 的內部位址；
- `ports` 明明有寫，為什麼沒有生效；
- 防火牆的行為為什麼和一般 Docker 不同。

如果還沒決定要不要使用 Rootless Docker，可以先看[權限模型、安裝與驗證](https://imfw.io/posts/2026/2026-07-21-production-rootless-docker/)。

## 流量多走了哪一層？

一般 Docker 的 daemon 直接在主機的 network namespace 裡建立 bridge 和防火牆規則。Rootless Docker 沒有這個權限，所以 bridge 與容器都放在另一個 network namespace，再由 RootlessKit 把流量接進去。

以預設的 `builtin` port driver 為例：

```text
外部用戶端
    │
    ▼
主機的 0.0.0.0:8080   ← rootlesskit process 在這裡 listen
    │
    ▼
Rootless Docker 的 network namespace
    │
    ▼
Docker bridge → 容器的 80
```

主機上可以直接看到負責 listen 的 process：

```bash
sudo ss -ltnp 'sport = :8080'
```

在測試 VM 裡，這道指令列出的 process 是 `rootlesskit`，不是容器裡的 web server。

`docker inspect` 顯示的容器 IP 不能從主機直接連線，因為容器 IP 只存在於 Rootless Docker 的 network namespace。[Docker 文件](https://docs.docker.com/engine/security/rootless/troubleshoot/)將這個結果列為預期行為。對外服務應該使用 `ports`，不要把主機上的 Nginx 指到容器 IP。

## 80/443 綁不住：三種做法

Linux 預設不讓一般使用者的 process 綁定特權連接埠（1024 以下）。直接執行：

```bash
docker run -d -p 80:80 traefik/whoami
```

會得到類似的錯誤：

```text
error while calling RootlessKit PortManager.AddPort():
cannot expose privileged port 80 ...
listen tcp4 0.0.0.0:80: bind: permission denied
```

處理方式有三種，差別在於權限開給誰。

| 做法 | 權限影響範圍 | 要注意的事 |
|---|---|---|
| 容器使用 8080/8443，前面由 host reverse proxy 或 load balancer 接 80/443 | 不必放寬 Rootless Docker 的權限 | 多維護一層 proxy |
| 替 `rootlesskit` 加上 `CAP_NET_BIND_SERVICE` | 只有這個執行檔 | 必須重啟 daemon；套件更新後要重新檢查 |
| 調低 `ip_unprivileged_port_start` | 主機上的所有一般使用者 process | 設定簡單，但放寬範圍最大 |

前面已經有 reverse proxy 時，我會選第一種。需要讓 Rootless Docker 裡的 Traefik 或 Nginx 直接綁定 80/443 時，再評估後兩種。

### 只替 rootlesskit 開權限

```bash
sudo setcap cap_net_bind_service=ep "$(command -v rootlesskit)"
systemctl --user restart docker
```

第二行不能省略。實測時，只執行 `setcap` 而沒有重啟 daemon，綁定 80 仍然失敗；重啟後才成功。重啟 daemon 可能中斷容器，請安排在維護時段執行。

### 調整整台主機的起始連接埠

```bash
echo 'net.ipv4.ip_unprivileged_port_start=80' | \
  sudo tee /etc/sysctl.d/90-rootless-ports.conf
sudo sysctl --system
```

官方文件的範例將數值設為 `0`，代表所有低號連接埠都開放。只需要 80/443 時，設成 `80` 就夠了，22 等更低的連接埠仍然受限。不過，80 到 1023 之間的連接埠也會一併開放，不是只開放 80 與 443。

這個設定在實測中不需要重啟 Docker daemon。

## 來源 IP 不見：先關掉 userland-proxy

我在測試 VM 裡用獨立的 network namespace 模擬外部用戶端，IP 設為 `10.99.0.2`，再向 `traefik/whoami` 發出請求。`traefik/whoami` 是小型 web server，會直接印出 TCP 連線的來源位址，不受 `X-Forwarded-For` 影響。

| 設定 | 容器看到的來源 IP |
|---|---|
| 預設：`slirp4netns` + `builtin` | `172.17.0.1` |
| `builtin`，關閉 `userland-proxy` | `10.99.0.2` |
| `slirp4netns` + `slirp4netns` port driver | `10.99.0.2` |
| `pasta` + `implicit` | `10.99.0.2` |

預設設定會讓所有訪客看起來都是同一個內部 IP。如果應用程式依照來源 IP 限流，一位訪客用完額度，其他人也會一起被擋。IP 白名單與稽核紀錄同樣會失去意義。

### 建議先試的做法

RootlessKit 3.0 以後，預設的 `builtin` driver 已經可以保留 TCP 來源 IP，但 Docker 的 `userland-proxy` 必須關閉。UDP 不在支援範圍內。

設定順序很重要：**先載入 `br_netfilter`，再關閉 `userland-proxy`。**

```bash
# 1. 立即載入，並設定開機自動載入
sudo modprobe br_netfilter
echo br_netfilter | sudo tee /etc/modules-load.d/docker.conf

# 2. 確認已載入
lsmod | grep br_netfilter
```

接著在 `~/.config/docker/daemon.json` 加入以下設定。檔案已有其他內容時，請合併設定，不要整份覆蓋：

```json
{
  "userland-proxy": false
}
```

最後重啟：

```bash
systemctl --user restart docker
```

官方文件寫的是「可能需要」載入 `br_netfilter`。在這次的 Ubuntu 24.04 環境裡，沒有載入模組的後果不是來源 IP 錯誤，而是整個 Docker daemon 無法啟動：

```text
cannot restrict inter-container communication or run without the userland proxy:
stat /proc/sys/net/bridge/bridge-nf-call-iptables: no such file or directory
```

載入模組後，daemon 恢復正常；Compose 自訂網路裡的容器也能看到真實來源 IP。

如果連續重啟失敗，還要留意 systemd 的啟動次數限制。這次安裝產生的 user service 限制 60 秒內最多啟動 3 次，超過後即使設定已經修好，也會繼續拒絕啟動。先清除失敗狀態：

```bash
systemctl --user reset-failed docker
systemctl --user start docker
```

### 什麼時候才換 driver？

RootlessKit 版本低於 3.0 時，可以改用 `slirp4netns` port driver 或 `pasta`。前者的連接埠轉送速度較慢；後者在 Docker 文件中仍標示為實驗性功能。

`pasta` 搭配 `implicit` 時，RootlessKit 會自動轉送 namespace 裡正在 listen 的連接埠，可能把沒打算公開的連接埠也接到主機。轉送也不一定立即生效：實測中，容器啟動後最久等了約 1 秒才能連線，太早檢查會誤判為失敗。

### 前面有 CDN 或 reverse proxy 時

保留 TCP 來源 IP，只能看到「直接連進來的那一端」。流量先經過 CDN 時，容器看到的會是 CDN 節點，不是訪客。

此時要由 Traefik、Nginx 或應用程式讀取 `X-Forwarded-For` 等 header，而且只能信任已知 proxy 送來的值。保留 TCP 來源 IP 仍然有用，因為 proxy 要先看得到直接連線者，才能判斷 header 可不可信。

## `ports` 沒有生效：檢查 `internal` 網路

我自己的部署也踩過這個坑。資料庫原本只接一個 `internal: true` 的網路，後來我替資料庫加上 `ports`，想透過 SSH tunnel 連線，結果必須移除 `internal`，`ports` 才會生效。

用最小的 Compose 設定就能重現：

```yaml
services:
  web:
    image: traefik/whoami
    ports: ["8081:80"]
    networks: [backend]

networks:
  backend:
    internal: true
```

`docker compose up -d` 不會報錯，容器也正常執行，主機的 8081 卻沒有任何 process 在 listen。查詢實際生效的連接埠：

```bash
docker inspect <container> --format '{{json .NetworkSettings.Ports}}'
```

輸出是：

```json
{"80/tcp":null}
```

`HostConfig.PortBindings` 仍會顯示 8081，因為那裡記錄的是「要求的設定」；`NetworkSettings.Ports` 才是「實際生效的結果」。

`internal` 網路的限制不是 Rootless Docker 獨有。同一台 VM 改用一般 Docker，`NetworkSettings.Ports` 的結果也是 `null`。

若容器確實需要對外，再接一個一般網路即可：

```yaml
services:
  web:
    image: traefik/whoami
    ports: ["8081:80"]
    networks: [backend, edge]

networks:
  backend:
    internal: true
  edge: {}
```

代價是容器也會因此取得對外連線能力。只給主機使用的服務，應再把 `ports` 限制在 loopback，例如 `127.0.0.1:5432:5432`。實測中，綁定 loopback 的連接埠可以從主機連線，外部用戶端則會被拒絕。

## 防火牆：Rootless Docker 會被 ufw 擋下

用過一般 Docker 的人，可能知道 `ports` 會繞過 ufw。[Docker 文件](https://docs.docker.com/engine/network/packet-filtering-firewalls/)也明確說明兩者並不相容。

Rootless Docker 的預設模式正好相反。我把 ufw 設為預設拒絕連入，只允許 SSH，再從外部用戶端連到 8080：

| 環境 | ufw 沒有允許 8080 | ufw 允許 8080 |
|---|---|---|
| 一般 Docker | 仍然連得到 | 未測 |
| Rootless Docker（預設 `builtin`） | 逾時 | 連得到 |

原因是一般 Docker 會在流量抵達 ufw 使用的 `INPUT` chain 之前先轉送封包。Rootless Docker 則由 `rootlesskit` 在主機上 listen，對 ufw 來說，和其他一般程式沒有差別。

從一般 Docker 搬到 Rootless Docker 後，原本連得到的服務突然逾時，就要檢查 ufw 有沒有放行。反過來說，這也讓 ufw 重新成為有效的一層防線，不必為了連線方便而關閉。

## 連不到時，照這個順序查

先確認設定，再檢查連線與 log。看到第一個不符合預期的結果，就停下來處理。

**1. 確認連到正確的 daemon**

```bash
docker context show
docker info --format '{{.SecurityOptions}}'
```

輸出應包含 `name=rootless`。主機同時裝有一般 Docker 時，很容易查錯 daemon。

**2. 確認連接埠真的生效**

```bash
docker inspect <container> --format '{{json .NetworkSettings.Ports}}'
sudo ss -ltnp
```

結果是 `null` 時，先檢查 `internal` 網路。有映射但主機沒有 listen 時，再查 daemon log。

**3. 先從主機測，再從外部測**

```bash
curl -v http://127.0.0.1:8080/
```

主機連得到、外部逾時，優先檢查 ufw 與雲端防火牆。外部立即收到 `connection refused`，則先確認 `ports` 是否只綁定 `127.0.0.1`。

**4. 確認正在使用的 driver**

```bash
ps -eo args | grep '[r]ootlesskit'
```

查看 `--net` 與 `--port-driver`。不要只看設定檔，因為 daemon 可能還沒重啟。

**5. 查看 daemon log**

```bash
journalctl --user -u docker -n 50 --no-pager
```

**6. 需要直接測試容器 IP 時，進入 Rootless Docker 的 namespace**

```bash
nsenter -U --preserve-credentials -m \
  -t "$(cat "$XDG_RUNTIME_DIR/docker.pid")" \
  nsenter -n"$XDG_RUNTIME_DIR/dockerd-rootless/netns" \
  curl http://<container-ip>/
```

官方文件提供的單行 `nsenter -U ... -n -m` 在這次環境會回報 `Operation not permitted`。測試環境的 daemon 使用 `--detach-netns`，容器網路位於另外保存的 `netns`，所以需要分兩步進入。

## 我會怎麼選？

單機部署先維持預設的 `builtin` driver，載入 `br_netfilter` 並關閉 `userland-proxy`，讓容器看到真實的來源 IP。80/443 交給前面的 reverse proxy；沒有前置 proxy 時，再替 `rootlesskit` 單獨加上 capability。

最後別只看 `docker ps`。請從另一台機器實際連線一次，再查看應用程式記錄的來源 IP。連線與來源 IP 都正確，網路才算設定完成。

## 參考資料

- [Docker Docs — Rootless mode troubleshooting](https://docs.docker.com/engine/security/rootless/troubleshoot/)
- [Docker Docs — Rootless mode tips](https://docs.docker.com/engine/security/rootless/tips/)
- [Docker Docs — Packet filtering and firewalls](https://docs.docker.com/engine/network/packet-filtering-firewalls/)
- [Docker Docs — Port publishing and mapping](https://docs.docker.com/engine/network/port-publishing/)
- [Docker Docs — Compose networks](https://docs.docker.com/reference/compose-file/networks/)
- [RootlessKit — Port drivers](https://github.com/rootless-containers/rootlesskit/blob/master/docs/port.md)
