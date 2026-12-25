---
title: 後量子密碼學 PQC 入門：從格密碼直覺到 OpenSSL 實作
date: 2026-12-25
tags:
  - security
  - cryptography
  - devops
description: 從「先存後解」威脅、NIST 三個正式標準、格密碼的玩具範例，到用 OpenSSL 3.5 實際跑 ML-KEM、ML-DSA 與混合 TLS，一次看懂 PQC 要換掉什麼、代價在哪裡、該從哪裡開始。
---

量子電腦還沒有能力破解 RSA，今天的加密流量卻已經暴露在風險裡。攻擊者可以先把加密封包錄下來，等十年後量子電腦成熟再慢慢解開。

後量子密碼學（Post-Quantum Cryptography，PQC）要處理的就是這個時間差。PQC 不需要量子電腦，在現有的 CPU 上就能執行，差別在於 PQC 依賴的數學難題，目前沒有已知的量子演算法能有效解開。

這篇文章會依序講清楚四件事：PQC 換掉的是哪一層密碼學、NIST 已經定案的標準是哪幾個、格密碼為什麼難破，以及怎麼用 OpenSSL 3.5 親手跑一次。

## PQC 換掉的是公鑰密碼，不是 AES

現代加密通訊大致分成兩層。公鑰密碼負責「在不安全的網路上協商出一把共享金鑰」與「證明這份資料是誰簽的」；對稱式密碼（例如 AES）負責用那把共享金鑰加密大量資料。

量子電腦對這兩層的威脅程度差很多：

| 密碼類別 | 代表演算法 | 量子攻擊 | 影響 |
|---|---|---|---|
| 公鑰：金鑰交換 | RSA、ECDH、X25519 | Shor 演算法 | 可在多項式時間內破解，需要整個換掉 |
| 公鑰：數位簽章 | RSA、ECDSA、Ed25519 | Shor 演算法 | 同上 |
| 對稱式加密 | AES-128、AES-256 | Grover 演算法 | 只有平方根等級的加速，維持足夠金鑰長度即可 |
| 雜湊 | SHA-256、SHA-3 | Grover 演算法 | 同上 |

NIST IR 8547 對這點講得很直接：NIST 核准的對稱式密碼標準受已知量子攻擊的影響，遠小於公鑰密碼標準。只要對稱式演算法提供至少 128 位元的古典安全強度，就被認為達到 PQC 安全分類中的 Category 1。

所以 PQC 遷移的主角是公鑰密碼。TLS 的 AES-GCM、ChaCha20-Poly1305 不需要因為量子電腦而更換，TLS 交握時的金鑰交換與憑證簽章才需要更換。

## 為什麼現在就要處理：先存後解

NIST IR 8547 用一個簡單的不等式說明遷移時程。假設：

- **X**：資料需要保密的年數。
- **Y**：組織完成遷移需要的年數。
- **Z**：能破解密碼的量子電腦還要幾年才會出現。

如果 X + Y 大於 Z，資料就會在保密期限內被解開。一份病歷要保密 20 年、遷移要花 5 年，就算量子電腦還要 15 年才出現，現在開始遷移也已經來不及了。

這個威脅叫做「harvest now, decrypt later」（先存後解，HNDL）。NIST IR 8547 把 HNDL 列為 PQC 遷移急迫的主要原因之一，並建議優先遷移金鑰交換。

數位簽章的情況不同。簽章只在驗證當下有意義。就算攻擊者十年後能偽造簽章，也改變不了當時的驗證結果，所以簽章不受 HNDL 影響。NIST IR 8547 仍然認為簽章遷移也很急迫，原因是簽章牽涉憑證、CA、韌體與程式碼簽署，需要協調的單位更多，耗時也更長。

## NIST 已經定案的標準

NIST 在 2024-08-13 發布了前三個正式的 PQC 標準。三個演算法都改了名字，舊名稱仍常出現在論文與舊文件中：

| 標準 | 正式名稱 | 原名 | 用途 | 數學基礎 |
|---|---|---|---|---|
| FIPS 203 | ML-KEM | CRYSTALS-Kyber | 金鑰封裝（取代 ECDH） | 模格（Module Lattice） |
| FIPS 204 | ML-DSA | CRYSTALS-Dilithium | 數位簽章（取代 ECDSA、RSA 簽章） | 模格 |
| FIPS 205 | SLH-DSA | SPHINCS+ | 數位簽章（備援） | 雜湊函式 |

還在路上的有兩個：

- **FN-DSA（預計為 FIPS 206）**：以 Falcon 為基礎的簽章演算法，簽章比 ML-DSA 小很多。截至 2026-12-11，NIST CSRC 的 PQC 專案頁面仍未列出 FIPS 206 草案。
- **HQC**：NIST 在 2025-03-11 宣布選入，定位是 ML-KEM 的備援。HQC 建立在錯誤更正碼上，不是格密碼。萬一格密碼出現突破性攻擊，HQC 仍然有另一套數學假設可以依靠。NIST 當時預估約一年後提出草案、2027 年定稿；截至本文查證日，NIST 的專案新聞頁同樣還沒有出現 HQC 草案。

NIST IR 8547 也建議了預設參數：ML-KEM 預設使用 **ML-KEM-768**，理由是安全餘裕大、效能代價合理。ML-KEM-768 屬於 Category 3，安全強度與 AES-192 相當。

SLH-DSA 存在的理由是分散風險。ML-KEM 與 ML-DSA 都建立在格密碼上，如果格密碼被攻破，兩個標準會同時失效。SLH-DSA 只依賴雜湊函式的安全性，假設更保守，代價是簽章更大、簽章速度更慢。

## 格密碼的直覺：在雜訊裡藏祕密

ML-KEM 與 ML-DSA 的安全性來自 Learning With Errors（LWE）問題，更精確地說是 LWE 的模格版本。LWE 的核心概念可以用國中數學理解。

給你一組線性方程式 `A·s = b`，求出未知向量 `s`。高斯消去法幾秒就能解。現在在每個方程式的結果上加一點小雜訊 `e`，變成 `A·s + e = b`，問題就完全不同了：雜訊讓消去法每做一步就放大一次誤差，維度一高，目前已知的古典與量子演算法都無法有效率地還原 `s`。

下面這段 Python 是一個玩具版 LWE 加密，只加密一個位元，參數小到毫無安全性可言。這段程式示範的是：持有私鑰的人能把雜訊濾掉，攻擊者卻做不到。

```python
# 玩具版 LWE：只為了看懂原理，參數極小，完全不安全
import random

q = 3329          # 與 ML-KEM 相同的模數
n = 8             # 祕密向量長度（ML-KEM-768 實際是 3 個 256 係數多項式）
m = 16            # 公開樣本數

def small():      # 小雜訊：-2..2
    return random.randint(-2, 2)

# 1. 金鑰產生：s 是私鑰；(A, b = A·s + e) 是公鑰
s = [small() for _ in range(n)]
A = [[random.randrange(q) for _ in range(n)] for _ in range(m)]
e = [small() for _ in range(m)]
b = [(sum(A[i][j] * s[j] for j in range(n)) + e[i]) % q for i in range(m)]

# 2. 加密一個位元：隨機挑一組列相加，再把 bit 放到 q/2 附近
def encrypt(bit):
    r = [random.randint(0, 1) for _ in range(m)]
    u = [sum(r[i] * A[i][j] for i in range(m)) % q for j in range(n)]
    v = (sum(r[i] * b[i] for i in range(m)) + bit * (q // 2)) % q
    return u, v

# 3. 解密：v - u·s 只剩「雜訊 + bit·q/2」，看它比較靠近 0 還是 q/2
def decrypt(u, v):
    d = (v - sum(u[j] * s[j] for j in range(n))) % q
    return 1 if q // 4 < d < 3 * q // 4 else 0

for bit in [0, 1, 1, 0]:
    u, v = encrypt(bit)
    print(bit, "->", decrypt(u, v))
```

執行結果：

```text
0 -> 0
1 -> 1
1 -> 1
0 -> 0
```

解密能成功的關鍵在第 3 步。展開 `v - u·s` 之後，`A·s` 的部分會互相抵銷，只剩下 `r·e + bit·(q/2)`。`r·e` 是一堆小雜訊的和，在這組參數下最多只有 32，遠小於判斷門檻 `q/4`（約 832）。所以持有 `s` 的人只要看結果靠近 0 還是靠近 1664，就能讀出位元。

攻擊者手上只有 `A`、`b`、`u`、`v`。要解開位元，攻擊者必須從 `A·s + e = b` 還原 `s`，或至少能把 `(A, b)` 和隨機數區分開來，而這正是 LWE 難題本身。

真正的 ML-KEM 和這個玩具版本主要有三個差異：

1. **用多項式取代整數**：ML-KEM 把向量與矩陣的每個元素換成有 256 個係數的多項式，ML-KEM-768 的祕密向量就是 3 個這樣的多項式。由多項式組成的向量在數學上稱為「模」，所以叫「模格」。改用多項式之後，金鑰小很多，運算也能用 NTT（數論轉換）加速。
2. **一次封裝 32 位元組**：ML-KEM 不是加密單一位元，而是一次傳遞一把 256 位元的共享金鑰。
3. **Fujisaki-Okamoto 轉換**：ML-KEM 解封裝時會重新加密一次並比對結果，用來抵抗主動竄改密文的攻擊。玩具版完全沒有這層保護。

## 範例一：用 OpenSSL 3.5 跑一次 ML-KEM

OpenSSL 3.5.0 在 2025-04-08 發布，加入了 ML-KEM、ML-DSA 與 SLH-DSA。OpenSSL 3.5 也是長期支援（LTS）版本，支援期限到 2030-04-08。只要 `openssl version` 顯示 3.5 以上，下面的指令都能直接執行。

先看懂 KEM（Key Encapsulation Mechanism，金鑰封裝機制）和傳統 Diffie-Hellman 的差別。Diffie-Hellman 是雙方各自出一半材料、合成同一把金鑰；KEM 則是單向的：

1. Alice 產生金鑰對，把公鑰交給 Bob。
2. Bob 用 Alice 的公鑰「封裝」：產生一把隨機共享金鑰，以及一份只有 Alice 能打開的密文。
3. Bob 把密文傳給 Alice，Alice 用私鑰「解封裝」，取得同一把共享金鑰。

用 OpenSSL 走一次：

```bash
# Alice：產生 ML-KEM-768 金鑰對，匯出公鑰
openssl genpkey -algorithm ML-KEM-768 -out alice.key
openssl pkey -in alice.key -pubout -out alice.pub

# Bob：用 Alice 的公鑰封裝，得到密文 ct.bin 與共享金鑰 bob_ss.bin
openssl pkeyutl -encap -inkey alice.pub -pubin -out ct.bin -secret bob_ss.bin

# Alice：用私鑰解封裝密文，得到自己的共享金鑰 alice_ss.bin
openssl pkeyutl -decap -inkey alice.key -in ct.bin -secret alice_ss.bin

# 檢查檔案大小，並比對兩邊的共享金鑰
wc -c alice_ss.bin bob_ss.bin ct.bin
cmp bob_ss.bin alice_ss.bin && echo SAME
```

實際輸出：

```text
      32 alice_ss.bin
      32 bob_ss.bin
    1088 ct.bin
    1152 total
SAME
```

兩邊各得到一把 32 位元組的共享金鑰，內容完全相同，而網路上只傳過公鑰與 1,088 位元組的密文。在 TLS 中，這把共享金鑰接著會進入金鑰衍生流程，產生 AES-GCM 等對稱式加密使用的工作金鑰。

## 範例二：ML-DSA 簽章與驗證

簽章流程和傳統演算法幾乎一樣。ML-DSA 直接對原始訊息簽章，雜湊由演算法內部處理，所以不需要另外指定 `-digest`。下面的指令加上 `-rawin`，只是明確表示輸入是原始訊息；在 OpenSSL 3.5 拿掉 `-rawin`，結果也相同：

```bash
# 產生 ML-DSA-65 簽章金鑰
openssl genpkey -algorithm ML-DSA-65 -out sign.key
openssl pkey -in sign.key -pubout -out sign.pub

# 對發布說明簽章
echo "release v1.2.3" > msg.txt
openssl pkeyutl -sign -inkey sign.key -in msg.txt -rawin -out msg.sig

# 驗證原始訊息
openssl pkeyutl -verify -pubin -inkey sign.pub -in msg.txt -rawin -sigfile msg.sig

# 拿同一份簽章去驗證被改過的訊息
echo "release v1.2.4" > bad.txt
openssl pkeyutl -verify -pubin -inkey sign.pub -in bad.txt -rawin -sigfile msg.sig
```

第一次驗證輸出 `Signature Verified Successfully`，第二次輸出 `Signature Verification Failure`。版本號碼只改一個字元，簽章就失效，這部分的行為和 Ed25519 完全一樣。

不一樣的是大小。這份 ML-DSA-65 簽章是 3,309 位元組，同一則訊息的 Ed25519 簽章只有 64 位元組。

## 代價：每個欄位都變大了

PQC 的運算速度大致可以接受，真正的成本是位元組。以下是在 OpenSSL 3.5.9 實測或依標準參數得到的大小：

| 用途 | 傳統演算法 | 大小 | PQC 演算法 | 大小 |
|---|---|---:|---|---:|
| 金鑰交換公鑰 | X25519 | 32 B | ML-KEM-768 | 1,184 B |
| 金鑰交換密文／回應 | X25519 | 32 B | ML-KEM-768 | 1,088 B |
| 簽章公鑰 | Ed25519 | 32 B | ML-DSA-65 | 1,952 B |
| 簽章 | Ed25519 | 64 B | ML-DSA-65 | 3,309 B |
| 簽章 | — | — | SLH-DSA-SHA2-128s | 7,856 B |
| 簽章 | — | — | SLH-DSA-SHA2-128f | 17,088 B |

SLH-DSA 的 `s` 與 `f` 是兩種取捨：`s`（small）簽章較小但簽得慢，`f`（fast）簽得快但簽章大一倍以上。在測試機器上，SLH-DSA-SHA2-128s 簽一則短訊息約需 0.28 秒，128f 約 0.02 秒。這個速度不適合 TLS 交握，但用在韌體簽章或長期保存的根憑證仍然可行。

這些數字會在三個地方造成實際影響：

- **TLS ClientHello 變大**：混合金鑰交換 X25519MLKEM768 的用戶端 key share 是 1,184 + 32 = 1,216 位元組，加上其他擴充欄位，ClientHello 很容易超過一個 1,500 位元組 MTU 的封包，必須拆成兩個 TCP 區段。如果老舊的中介裝置或防火牆預期 ClientHello 只佔一個封包，就可能在這裡出問題，上線前值得實測。
- **憑證鏈變大**：一條憑證鏈有多張憑證，每張都帶公鑰與簽章。全部換成 ML-DSA 之後，交握時傳輸的位元組會明顯增加，這也是 FN-DSA 受到期待的原因。
- **儲存與嵌入式裝置**：資料庫欄位長度、HSM 與智慧卡的記憶體、封包格式的長度欄位，都可能寫死了舊演算法的大小。

## 範例三：確認 TLS 是否已經使用混合金鑰交換

目前網路上部署範圍很廣的 PQC，是 TLS 1.3 的 **X25519MLKEM768**。名稱已經說明了內容：同時做一次 X25519 與一次 ML-KEM-768，把兩把共享金鑰串在一起再衍生工作金鑰。

OpenSSL 3.5 的預設 key share 已經會送出 X25519MLKEM768，所以用 `s_client` 連線就能看到協商結果：

```bash
echo | openssl s_client -connect cloudflare.com:443 -servername cloudflare.com 2>/dev/null \
  | grep -E "Protocol|Negotiated TLS1.3 group"
```

```text
Negotiated TLS1.3 group: X25519MLKEM768
Protocol: TLSv1.3
```

把 `cloudflare.com` 換成自己的網域，就能檢查自家伺服器。如果只看到 `X25519` 或 `secp256r1`，代表伺服器端的 TLS 函式庫或設定還沒有啟用 PQC 群組。想強制測試，可以限定 TLS 1.3，並且只送出 PQC 群組：

```bash
openssl s_client -connect example.com:443 -tls1_3 -groups X25519MLKEM768
```

伺服器不支援時，交握會直接失敗，比看預設協商結果更明確。一定要加 `-tls1_3`：少了這個參數，只支援 TLS 1.2 的伺服器可能改用 DHE 完成交握，看起來像測試通過。

### 為什麼要混合，而不是直接換成 ML-KEM

ML-KEM 是新演算法，部署時間還短。混合模式的目的是避險：只要 X25519 與 ML-KEM 其中一個沒被攻破，衍生出的金鑰就仍然安全。X25519 經過多年檢驗，能擋住今天的古典攻擊；ML-KEM 能擋住未來的量子攻擊。兩者疊加之後，就算 ML-KEM 日後被發現有弱點，至少還有 X25519 撐住。

NIST IR 8547 第 3.2 節與第 4.1.2 節也替這種做法開了門：只要組合式金鑰交換的其中一個輸入來自 NIST 核准的方案（例如 ML-KEM），即使另一個輸入是不被核准的演算法，整體仍可以通過 FIPS 140 驗證。NIST 同時提醒，混合方案會增加實作複雜度，通常被視為過渡措施。

## NIST 的時間表：2030 棄用、2035 停用

NIST 在 2026-10-27 發布了 IR 8547 正式版，列出現有量子脆弱演算法的退場時程：

| 演算法 | 用途 | 2030 年之後 | 2035 年之後 |
|---|---|---|---|
| RSA | 簽章、金鑰交換 | 棄用（deprecated） | 停用（disallowed） |
| ECDSA、EdDSA | 簽章 | 棄用 | 停用 |
| ECDH、DH、MQV | 金鑰交換 | 棄用 | 停用 |

「棄用」代表仍可使用但需承擔風險，「停用」代表不得在 NIST 標準與指引下使用。正式版把所有安全強度的量子脆弱公鑰演算法都放進同一個時程，不再像草案那樣區分 112 位元與 128 位元。

IR 8547 也明確表示，2030–2035 這段緩衝期是保留給低風險系統，以及受限於舊架構的應用。美國聯邦的高價值資產與高衝擊系統另有更早的期限：金鑰交換須在 2030-12-31 前、數位簽章須在 2031-12-31 前改用 PQC。

即使你的系統不受美國聯邦規範約束，這張時程表仍然重要。FIPS 140 驗證、雲端服務商、硬體廠商與合規框架通常會跟著 NIST 的時程走，供應鏈遲早會把壓力傳到你身上。

## 遷移從哪裡開始

PQC 遷移最常見的錯誤，是一開始就想替換所有演算法。比較務實的順序如下：

1. **盤點密碼學使用位置**：列出所有 TLS 端點、VPN、SSH、程式碼簽署、資料庫加密、JWT、HSM 與第三方 SDK。找不到的地方就無法遷移。
2. **優先處理金鑰交換**：金鑰交換受 HNDL 威脅，而且混合 TLS 已經有成熟實作。升級到 OpenSSL 3.5 以上，或確認 CDN 與負載平衡器支援 X25519MLKEM768，通常是投資報酬率最高的第一步。
3. **檢查中介裝置**：在測試環境用 `s_client -tls1_3 -groups X25519MLKEM768` 實際走過防火牆、WAF 與代理伺服器，確認變大的 ClientHello 不會被截斷或丟棄。
4. **規劃簽章遷移**：憑證、程式碼簽署與韌體簽章牽涉 CA 與用戶端支援，時程最長。先找出驗證端是否支援 ML-DSA，再決定要用雙簽章還是直接切換。
5. **建立密碼敏捷性**：把演算法名稱、金鑰長度與憑證格式放進設定，而不是寫死在程式裡。PQC 標準仍在演進，FN-DSA 與 HQC 還沒定稿，下一次更換不會太遠。

有兩件事不用急著做：不需要把 AES-256 換成別的演算法，也不需要自己實作 ML-KEM。PQC 演算法對時序攻擊相當敏感，請使用 OpenSSL 這類經過廣泛審查與持續維護的函式庫。

## 第一步：先看自家網站協商了什麼

PQC 不是遙遠的未來技術。ML-KEM、ML-DSA 與 SLH-DSA 都是正式標準，OpenSSL 3.5 內建了這三個演算法，連到 Cloudflare 的 TLS 交握也預設協商混合金鑰交換。

真正的工作不在演算法，而在盤點與相容性：哪些系統還在用 RSA、哪些裝置撐不住變大的封包、哪些簽章鏈需要多年協調。今天先用一行 `openssl s_client` 檢查自家網站協商的是哪個群組，答案就是第一份待辦清單。

## 參考資料

- NIST，〈NIST Releases First 3 Finalized Post-Quantum Encryption Standards〉，2024-08-13：<https://www.nist.gov/news-events/news/2024/08/nist-releases-first-3-finalized-post-quantum-encryption-standards>
- NIST，FIPS 203：Module-Lattice-Based Key-Encapsulation Mechanism Standard：<https://nvlpubs.nist.gov/nistpubs/fips/nist.fips.203.pdf>
- NIST，〈NIST Selects HQC as Fifth Algorithm for Post-Quantum Encryption〉，2025-03-11：<https://www.nist.gov/news-events/news/2025/03/nist-selects-hqc-fifth-algorithm-post-quantum-encryption>
- NIST，IR 8547 *Transition to Post-Quantum Cryptography Standards*（Final，2026-10-27）：<https://csrc.nist.gov/pubs/ir/8547/final>
- NIST，〈NIST Report Provides Guidelines for Transition to Post-Quantum Cryptography Standards〉，2026-10-27：<https://www.nist.gov/news-events/news/2026/10/nist-report-provides-guidelines-transition-post-quantum-cryptography>
- NIST CSRC，Post-Quantum Cryptography 專案新聞（2026-12-10 更新）：<https://csrc.nist.gov/projects/post-quantum-cryptography/news>
- OpenSSL，OpenSSL 3.5 Release Notes：<https://openssl-library.org/news/openssl-3.5-notes/>
- OpenSSL，Release Strategy（LTS 支援期限）：<https://openssl-library.org/policies/releasestrat/>
