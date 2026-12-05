# CME Synthetic Terminal

Giá CME ước tính realtime = **giá CFD realtime + Basis (đo từ dữ liệu CME trễ)**.

Nền tảng web theo dõi biểu đồ CME Futures (`ES`, `NQ`, `GC`, `CL`) bằng cách kết hợp
dữ liệu nến 1 phút trễ của CME (yfinance) với luồng giá realtime của CFD (Finnhub),
làm tròn theo đúng tick size của sàn. Toàn bộ chạy local, miễn phí.

> Đây là giá **mô phỏng/ước tính**, không phải dữ liệu khớp lệnh chính thức của CME.
> Không dùng để giao dịch thật hoặc ra quyết định tài chính.

---

## 1. Kiến trúc

```
┌──────────────────────────── Backend (FastAPI, asyncio) ────────────────────────────┐
│                                                                                    │
│  Luồng 0 — CFD Bar Store (liên tục)                                                │
│    Finnhub tick ─► gom nến 1m OHLC ─► RAM (24–48h) + SQLite (persist)               │
│                                           │                                        │
│  Luồng 1 — Basis Engine (15 phút/lần, chạy nền)                                   │
│    yfinance ES=F ─┐                        │                                        │
│                   ├─► căn cùng timestamp ──┴─► Basis = CME_close - CFD_close      │
│    store CFD 1m  ┘                                        │                        │
│                                                            ▼                        │
│                                                   in-memory cache                  │
│                                                            │                        │
│  Luồng 2 — Price Synthesizer (liên tục)                    │                        │
│    Finnhub WS (OANDA:SPX500_USD …) ─► CFD_price ───────────┼─► CFD_price + Basis   │
│                                                            │        │               │
│                                              round(p / tick) * tick │               │
│                                                                     ▼               │
│                                              FastAPI WebSocket /ws/price            │
│                                                                                     │
│  Fallback: nếu Finnhub im lặng/không có key → poll yfinance 1m (chậm nhưng không   │
│  để biểu đồ "chết"). REST /api/history trả 200+ nến CME + nến bridge lấp khoảng  │
│  trễ 10–15 phút, đánh dấu is_synthetic, volume 0, UI vẽ cùng màu nến CME thật.     │
└─────────────────────────────────────────────────────────────────────────────────────┘
                                        │ WS + REST
                                        ▼
┌──────────────────── Frontend (Next.js + Lightweight Charts) ───────────────────────┐
│  Toolbar vẽ (trái) · Chart nến + overlay canvas · Stats panel (phải trên)            │
│  localStorage: nét vẽ lưu riêng theo từng mã ES/NQ/GC/CL                            │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

## 2. Cấu trúc thư mục

```
backend/
  app/
    config.py         # mapping CME ↔ CFD, tick size, env settings
    market_state.py   # cache in-memory: basis, tick cuối, health
    basis_engine.py   # Luồng 1 (yfinance, 15 phút, căn timestamp)
    realtime.py       # Luồng 2 (Finnhub WS, synthesizer, rounding, broadcast, fallback)
    history.py        # REST history + resample + bridge nến CFD
    yf_client.py      # wrapper yfinance (cache TTL, chuẩn hoá UTC)
    main.py           # FastAPI app, /ws/price, REST, heartbeat, reconnect
  requirements.txt
  .env.example
frontend/
  app/                # Next.js App Router (layout, globals.css, page)
  components/         # Terminal, PriceChart, Toolbar, StatsPanel, DrawingEditor
  lib/                # types, constants, drawings engine, feed hook, storage
  .env.local.example
```

## 3. Yêu cầu

- Python **3.11+** (đã test với 3.14)
- Node.js **20+** (đã test với 24)
- Tài khoản Finnhub miễn phí (không bắt buộc để chạy thử, nhưng nên có để realtime)

## 4. Lấy Finnhub API key (miễn phí)

1. Mở https://finnhub.io/register và tạo tài khoản.
2. Vào **Dashboard** → copy **API key**.
3. Dán vào `backend/.env`:

```env
FINNHUB_API_KEY=your_key_here
```

Free plan của Finnhub: 60 request/phút, WebSocket tối đa 50 symbols và **1 kết nối
cho mỗi key** (backend đã chỉ mở đúng 1 kết nối). Theo tài liệu Finnhub, trades
WebSocket hỗ trợ forex; broker OANDA được hỗ trợ stream. Nếu key/plan của bạn không
trả tick cho một symbol nào đó, hệ thống tự chuyển sang fallback yfinance và UI hiển
thị trạng thái `fallback` thay vì `finnhub live`.

## 5. Chạy Backend

```bash
cd backend

python -m venv .venv

# Windows (Git Bash / PowerShell)
source .venv/Scripts/activate
# macOS / Linux
# source .venv/bin/activate

pip install -r requirements.txt

cp .env.example .env      # rồi điền FINNHUB_API_KEY
uvicorn app.main:app --reload --port 8000
```

- API docs (Swagger): http://127.0.0.1:8000/docs
- Health check: http://127.0.0.1:8000/health

Lần chạy đầu tiên, Basis Engine cần vài giây để tải nến từ Yahoo. Nếu dữ liệu chưa
sẵn sàng, `/api/history` sẽ tự chờ và tính basis on-demand.

## 6. Chạy Frontend

```bash
cd frontend
npm install
cp .env.local.example .env.local
npm run dev
```

Mở http://localhost:3000

Build production:

```bash
npm run build && npm start
```

## 7. Hai luồng dữ liệu hoạt động thế nào

### Luồng 0 — CFD Bar Store (`backend/app/bar_store.py`)

- Mỗi tick CFD từ Finnhub được gom theo bucket 1 phút UTC:
  `open = tick đầu`, `high/low = max/min`, `close = tick cuối`, `volume = 0`,
  cờ `is_synthetic = true`.
- Giữ `CFD_BUFFER_HOURS` (mặc định 48h) gần nhất trong RAM, đồng thời ghi
  `INSERT OR REPLACE` vào SQLite (`CFD_STORE_PATH`, mặc định `data/cfd_1m.sqlite`,
  nằm trong `.gitignore`) mỗi `CFD_FLUSH_SECONDS` (30s) và khi shutdown.
- Khi restart, store nạp lại cửa sổ đã lưu — không mất nến dùng để lấp gap.
- Chỉ tick **CFD** được ghi vào đây; poller yfinance phát giá CME trễ nên không ghi.

### Luồng 1 — Basis Engine (`backend/app/basis_engine.py`)

- Chạy ngay khi server khởi động, sau đó lặp mỗi `BASIS_REFRESH_SECONDS` (mặc định 900s).
- Tải nến 1m gần nhất của CME (`ES=F`, `NQ=F`, `GC=F`, `CL=F`).
- **Ưu tiên đo basis từ CFD Bar Store**: tìm nến CFD 1m đã đóng tại **đúng bucket
  1 phút UTC** của nến CME (quét ngược tối đa 40 nến, căn cả hai về `floor(ts/60)`).
  Dùng **cặp mới nhất** hợp lệ (không phải median nhiều bar) để basis khớp "ngay bây
  giờ" → seam giữa nến CME cuối và nến bridge đầu có residual ~0. Nguồn này chạy
  24/5 nên lấy được cả GC/CL.
- Nếu store chưa phủ tới (lần chạy đầu), mới fallback sang `CFD_HISTORY_*` trên
  yfinance, căn tại **cùng một cây nến đóng cửa** (intersection timestamp, nearest
  ±3 phút):

```
Basis = CME_Close_Price - CFD_Close_Price
```

- Basis lệch quá 5% so với giá CFD bị bỏ (bảo vệ khỏi cặp ticker/symbol sai).
- Kết quả lưu trong RAM (`MarketState.basis`), kèm timestamp nến, thời điểm tính, nguồn
  (`cfd-store:…` hoặc `yfinance:…`). `/api/history` tự gọi `ensure_basis` khi basis
  cũ hơn một chu kỳ, nên basis luôn được refresh theo yêu cầu thay vì chờ loop.
- Nếu một cặp mới lệch quá 5 tick so với basis đang cache, giữ nguyên basis cũ
  (bảo vệ khỏi bar sai/misaligned) thay vì nhảy đột ngột.
- Mỗi symbol lỗi được cô lập (try/except) — một symbol fail không làm chết luồng.

### Luồng 2 — Price Synthesizer (`backend/app/realtime.py`)

- Kết nối `wss://ws.finnhub.io?token=...`, subscribe các CFD symbol.
- Với mỗi tick CFD:

```python
Synthetic_CME_Price = CFD_Realtime_Price + Basis
Synthetic_CME_Price = round(Synthetic_CME_Price / tick_size) * tick_size
```

- Tick trùng giá trong cùng giây bị bỏ qua, sau đó broadcast xuống browser qua
  `{"type":"tick", ...}`.
- Mất kết nối → reconnect với backoff 2s → 60s, resubscribe tự động, server không sập.
- **Fallback poller**: nếu Finnhub không có key hoặc không gửi tick cho symbol đó
  (`FINNHUB_QUIET_SECONDS`), backend poll nến 1m của nguồn CFD proxy. Tick được gắn
  timestamp của **cây nến** (không phải "bây giờ"), và nến cũ hơn
  `FALLBACK_STALE_SECONDS` bị bỏ — nhờ vậy thị trường đóng cửa không vẽ đường phẳng
  giả vào tương lai.

### Bridge lịch sử (`backend/app/history.py`)

yfinance trễ ~10–15 phút nên nến cuối luôn nằm trong quá khứ. Nếu khoảng trống ≤
`BRIDGE_GAP_MAX_SECONDS` (6h), backend lấp **gần như toàn bộ dải** tới hiện tại bằng
nến CFD 1m trong store, cộng basis hiện hành, rồi ghép vào (đánh dấu `is_synthetic`,
`volume = 0`). Nến CME thật luôn thắng khi trùng bucket, nên bridge không bao giờ ghi
đè dữ liệu sàn.

- Phần đầu gap mà store chưa phủ (lần chạy đầu tiên, hoặc sau khi backend tắt lâu)
  được lấp tạm bằng ETF Mỹ (`BRIDGE_PROXY_*`: `SPY`/`QQQ`/`GLD`/`USO`) có phiên mở
  rộng 04:00–20:00 ET, nhân với tỉ lệ quy đổi về mức giá CME. Khi store đã phủ đủ,
  proxy không được dùng nữa.
- **Giữ nguyên khoảng nghỉ bảo trì 17:00–18:00 ET**: cả CME lẫn CFD đều đóng cửa ở đó,
  nên bucket trong khung này không bao giờ được bịa nến.
- Giờ Mỹ (ET) được tính bằng quy tắc DST của Mỹ, không phụ thuộc `tzdata` trên Windows.

### REST + WebSocket của backend

| Endpoint | Mô tả |
| --- | --- |
| `GET /health` | trạng thái server, feed, số client |
| `GET /api/symbols` | mapping symbol, tick size, timeframe |
| `GET /api/state` | snapshot basis/tick/health của mọi symbol |
| `GET /api/basis/{symbol}` | basis hiện tại (tính on-demand nếu cần) |
| `GET /api/history?symbol=ES&timeframe=1m&limit=300&bridge=true` | nến lịch sử |
| `WS /ws/price` | nhận `{"action":"subscribe","symbol":"ES"}` → nhận tick |

Message types: `hello`, `snapshot`, `tick`, `basis`, `status` (heartbeat 5s), `pong`.

## 8. Frontend

- Thanh trên: chọn `ES` / `NQ` / `GC` / `CL`, khung `1m` / `5m` / `15m` / `1H`, badge
  trạng thái feed (xanh `WS LIVE` khi pipeline Finnhub sống, vàng `WS CONNECTING` /
  `WS RECONNECTING` khi chưa/đang nối lại; đổi màu mượt, không nháy).
- Stats panel góc phải trên: giá CME ước tính, giá CFD gốc, Basis (kèm độ tuổi nến
  basis), nguồn feed, cảnh báo khi thiếu key/basis.
- Nến hiện tại cập nhật theo từng tick; nến lịch sử tải 300 cây khi mở trang hoặc đổi
  symbol/timeframe; chart tự cuộn theo thời gian thực nếu đang ở mép phải.
- **Nến bridge (synthetic)** được vẽ bằng series thứ hai nhưng dùng **cùng bảng màu**
  với nến CME (không làm mờ), volume 0, không có price line riêng, nên dải nến liền
  mạch từ quá khứ đến hiện tại. Cách phân biệt: hover hiện OHLC + nhãn
  `SYNTHETIC BRIDGE`, và footer ghi số nến `bridged`.
- Toàn bộ text UI dùng tiếng Anh cho gọn, tài liệu tiếng Việt.

### Thanh công cụ vẽ

| Công cụ | Cách dùng |
| --- | --- |
| Cursor | chọn nét vẽ, kéo thân/điểm neo để di chuyển; double-click để mở bảng chỉnh |
| Trend line | kéo từ điểm A → B (hỗ trợ chế độ nam châm) |
| Horizontal line | click 1 lần tại mức giá cần đánh dấu |
| Rectangle / Box | kéo để tạo vùng Order Block / FVG, chỉnh màu + opacity |
| Fibonacci | kéo từ swing low → swing high, tự chia 0 / .236 / .382 / .5 / .618 / .786 / 1 |
| Long / Short position | kéo từ Entry → Take Profit; SL đối xứng theo R:R, hiển thị R:R + ticks |
| Measure | kéo 2 điểm, hiện số ticks, điểm và % biến động |

- **Magnet**: bật nút nam châm ở cuối toolbar để bắt dính vào High/Low/Open/Close của nến.
- Phím `Delete` / `Backspace`: xoá nét đang chọn. `Esc`: huỷ thao tác, bỏ chọn, về cursor.
- Double-click nét vẽ: đổi màu, độ dày, opacity, R:R (với position) hoặc xoá.
- Nét vẽ tự lưu vào `localStorage` với key `cme-synth-drawings:v1:<SYMBOL>`; F5 không mất.

## 9. Cấu hình

`backend/.env` (xem `.env.example`):

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `FINNHUB_API_KEY` | rỗng | key Finnhub; thiếu key → chỉ dùng fallback |
| `BASIS_REFRESH_SECONDS` | `900` | chu kỳ tính basis |
| `HISTORY_DEFAULT_LIMIT` | `200` | số nến mặc định |
| `BRIDGE_GAP_MAX_SECONDS` | `21600` | giới hạn khoảng trống được bridge |
| `ENABLE_YF_FALLBACK_POLL` | `true` | bật poll yfinance khi Finnhub im |
| `FALLBACK_POLL_SECONDS` | `15` | chu kỳ poll |
| `FALLBACK_STALE_SECONDS` | `1800` | bỏ nến fallback cũ hơn mức này |
| `FINNHUB_QUIET_SECONDS` | `45` | coi Finnhub "im" sau bao lâu |
| `CORS_ORIGINS` | localhost:3000 | origin được phép |
| `CFD_HISTORY_ES/NQ/GC/CL` | `^GSPC`, `^NDX`, rỗng, rỗng | ticker 1m dự phòng để đo basis |
| `CFD_POLL_ES/NQ/GC/CL` | `^GSPC`, `^NDX`, `GC=F`, `CL=F` | ticker 1m dùng làm fallback quote |
| `CFD_STORE_PATH` | `data/cfd_1m.sqlite` | file SQLite lưu nến CFD 1m |
| `CFD_BUFFER_HOURS` | `48` | số giờ nến CFD giữ trong RAM/đĩa |
| `CFD_FLUSH_SECONDS` | `30` | chu kỳ ghi nến CFD xuống đĩa |
| `BRIDGE_PROXY_ES/NQ/GC/CL` | `SPY`, `QQQ`, `GLD`, `USO` | ETF dùng khi store chưa có dữ liệu |

`frontend/.env.local`:

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `NEXT_PUBLIC_API_URL` | `http://127.0.0.1:8000` | base URL REST |
| `NEXT_PUBLIC_WS_URL` | suy ra từ API URL | endpoint WebSocket |

## 10. Hạn chế đã biết

1. **Không phải giá CME thật.** Basis đo trên dữ liệu trễ, sau đó áp lên CFD realtime.
   Khi basis trôi (carry, dividend, contango, spread của broker) giá ước tính lệch.
2. **Nguồn basis là proxy của Yahoo.** Không có chuỗi spot miễn phí cho Vàng và WTI:
   - `GC`, `CL` mặc định **không có basis** (basis = 0, `basis_ready=false`), giá phản
     ánh CFD (hoặc nến future trễ ở chế độ fallback). Muốn có basis, đặt
     `CFD_HISTORY_GC` / `CFD_HISTORY_CL` bằng một ticker 1m spot bạn có quyền truy cập.
   - `ES` / `NQ` dùng `^GSPC` / `^NDX`; nến cash chỉ có trong giờ cash, nên basis được
     căn tại lần đóng cửa cash gần nhất (thường là hôm trước). Stats panel hiển thị
     tuổi của cây nến basis để bạn biết.
3. **yfinance trễ 10–15 phút** và có thể rate-limit; history được cache 20 giây.
4. **Finnhub free**: 1 kết nối/key; một số symbol có thể không stream (khi đó fallback
   tự bật, dữ liệu chậm hơn nhưng biểu đồ vẫn sống).
5. **Bridge tối đa 6 giờ** để tránh bịa nến qua cuối tuần/ngày lễ.
6. **Nến bridge là ước tính.** Chúng được gom từ tick CFD + basis cache nên có thể lệch
   vài tick so với sàn; UI dùng chung màu nến, phân biệt bằng nhãn `SYNTHETIC BRIDGE`
   khi hover và số `bridged` ở footer.
7. **Khoảng nghỉ bảo trì 17:00–18:00 ET vẫn để trống** (cả CME lẫn CFD đóng cửa).
   Các gap do nguồn Yahoo cắt series (khoảng 11 phút quanh 00:00 ET) sẽ được lấp bằng
   nến CFD của store.
8. **GC/CL có basis sau ~10 phút chạy** — khi store đã có nến CFD trùng timestamp
   với nến CME. Trước đó basis là `n/a` và giá ước tính phản ánh CFD.
6. Chỉ dành cho mục đích học tập/cá nhân. Không phải lời khuyên đầu tư.

## 11. Troubleshooting

| Hiện tượng | Xử lý |
| --- | --- |
| Chart trống, log `No 1m bars` | Yahoo rate-limit/tạm lỗi — đợi vài phút, hoặc đổi mạng; thử `curl "http://127.0.0.1:8000/api/history?symbol=ES"` |
| `WS RETRYING` | Backend chưa chạy, sai port, hoặc `NEXT_PUBLIC_API_URL` sai; kiểm tra `http://127.0.0.1:8000/health` |
| Basis `n/a` | Store chưa có nến CFD trùng timestamp (mới chạy <10 phút) hoặc yfinance lỗi; xem `/health` → `cfd_store` |
| Trống 65 phút buổi tối (ET) | Nghỉ bảo trì CME 17:00–18:00 ET — bình thường, không có dữ liệu |
| Trống 1 đoạn ngắn ở mép phải | Store chưa phủ hết gap; đợi tick tích lũy hoặc kiểm tra `cfd_store` trong `/health` |
| `base_URL` lỗi CORS | thêm origin vào `CORS_ORIGINS` rồi restart backend |
| Giá đứng yên ngoài giờ cash | Bình thường khi không có Finnhub key: fallback cash proxy đóng cửa. Điền key để lấy CFD 24/5 |
| Muốn reset nét vẽ | DevTools → Application → Local Storage → xoá key `cme-synth-drawings:v1:<SYMBOL>` |
