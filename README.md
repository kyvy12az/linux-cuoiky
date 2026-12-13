# Hệ thống Giám sát, Phân tích và Dự báo sớm Nguồn cung & Biến động Giá Linh kiện Điện tử trên nền tảng Đa máy chủ Ubuntu Server

Hệ thống thu thập tự động dữ liệu giá, tồn kho, thời gian giao hàng (`lead_time`) và tin tức chuỗi cung ứng từ nhiều khu vực (`US`, `EU`, `CN`, `JP`, `SG`, `VN`), lưu trữ chuỗi thời gian tập trung trên cụm **5 máy ảo Ubuntu Server** kết nối qua **Tailscale Mesh VPN**, tích hợp **2 AI Local dùng GPU máy thật** với cơ chế **Failover 2 chiều**, hiển thị trực quan trên **Web Dashboard** và cảnh báo qua **Telegram Bot**.

---

## 1. Kiến trúc tổng thể (5 Node Ubuntu Server)

```text
  [P1: Ubuntu VM 1]                        [P2: Ubuntu VM 2]
  Collector Quốc tế                        Scraper CN/VN & RSS
  (DigiKey, Mouser,                        (LCSC, Shop VN,
   Element14, TME, Tỷ giá)                  EE Times, TrendForce)
         │                                        │
         └──────────────▶ POST /api/v1/ingest/market ◀──────────────┘
                                   │
                                   ▼
                 [P5: Ubuntu VM 5 - CORE & GATEWAY]
                 ├── TimescaleDB (PostgreSQL) & Redis
                 ├── FastAPI Gateway + AI Failover Router
                 ├── Web Dashboard (https://dashboard.kyvydev.software/)
                 ├── Prometheus + Grafana + Node Exporter (:9100)
                 └── Telegram Alert Bot (t.me/KyvyLinhKienAlertBot)
                          │                        │
         ┌──── (Tailscale Mesh VPN) ────┬──────────┘
         ▼                              ▼
[P3: Ubuntu VM 3 - AI-1]       [P4: Ubuntu VM 4 - AI-2]
├── Ensemble Forecasting       ├── NLP Tin tức chuỗi cung ứng
│   (LightGBM/HGBR/Ridge/Holt) ├── Chuẩn hóa tên VN -> MPN
├── Risk & Sourcing Shift      └── Backup /ai/forecast
├── Ollama GPU (Deep 2-Pass)       (Gánh tải khi P3 tắt)
└── Backup NLP & Map-MPN                │
         │                              ▼
         ▼                      [GPU Máy thật P4]
[GPU Máy thật P3 (GTX 1650)]
```

---

## 2. Phân công 5 thành viên (5 Node)

| Node | Vai trò | Thành phần chính | Nhiệm vụ |
|---|---|---|---|
| **Node 1 (P1)** | Collector Quốc tế | Python Async Collector | Lấy dữ liệu miễn phí qua DigiKey API v4, Mouser API, Element14 API, TME API theo từng khu vực (`US`, `EU`, `JP`, `SG`, `VN`) và tỷ giá ngoại tệ (Frankfurter, Vietcombank). |
| **Node 2 (P2)** | Scraper CN/VN & Tin tức | Playwright / Scrapy / `feedparser` | Cào giá & tồn kho từ LCSC (`CN`), các cửa hàng Việt Nam (`hshop.vn`, `banlinhkien.vn`, `thegioiic.com`...) và RSS tin tức bán dẫn (EE Times, SemiWiki, TrendForce). |
| **Node 3 (P3)** | **AI-1: Dự báo Định lượng & GPU #1** | FastAPI (`:8003`), LightGBM + HGBR + Ridge + Holt, Ollama (`qwen3:4b`) | Dự báo giá & tồn kho 7–90 ngày kèm Walk-Forward Backtest (`MAE`, `RMSE`, `MAPE`), tính điểm rủi ro theo nhóm hàng, gợi ý chuyển vùng nhập hàng, suy luận sâu 2-Pass trên GPU và dự phòng `/ai/nlp-news`, `/ai/map-mpn` cho P4. |
| **Node 4 (P4)** | **AI-2: NLP Tin tức, Map MPN & GPU #2** | FastAPI AI-2, Ollama GPU | Phân tích tác động tin tức chuỗi cung ứng, chuẩn hóa tên sản phẩm shop Việt Nam về mã MPN chuẩn, và cung cấp `/ai/forecast` dự phòng khi P3 tắt. |
| **Node 5 (P5)** | **Core DB, Gateway, Dashboard & Monitoring** | TimescaleDB, FastAPI Gateway (`:8000`), Web UI, Prometheus, Grafana, Telegram Bot | Lưu trữ chuỗi thời gian, điều phối Failover giữa P3 & P4, giao diện tra cứu & giám sát 5 node, và đẩy cảnh báo qua Telegram Bot. |

---

## 3. Phạm vi linh kiện & Chuẩn hóa dữ liệu

Hệ thống hỗ trợ 6 nhóm sản phẩm thông qua trường `component_group` (và tự động quy đổi về giá/tồn kho trên từng đơn vị lẻ bằng `pack_qty`):

| Mã `component_group` | Nhóm sản phẩm | Ví dụ điển hình |
|---|---|---|
| `ic_mcu` | Vi mạch tích hợp & Vi điều khiển | `STM32F103C8T6`, `ESP32-C3`, `LM2596S-ADJ`, `LM358DR`, `NE555P` |
| `discrete` | Bán dẫn rời (MOSFET, Transistor, Diode) | `IRF540N`, `IRF3205`, `BC547B`, `SS14`, `1N5408` |
| `passive` | Linh kiện thụ động (Điện trở, Tụ điện, Cuộn cảm) | `GRM188R71H104KA93D`, `RC0603...` |
| `sensors_modules` | Cảm biến & Module nhúng | `DHT22`, `BME280`, `MPU6050`, `HC-SR04` |
| `electromechanical_connectors` | Cơ điện, Quang điện & Kết nối | `SRD-05VDC-SL-C`, `PC817`, `JST-XH` |
| `pc` | Phần cứng PC (RAM, SSD, CPU, VGA) | `KF556C40BB-16`, `RTX5090`, `MZ-V8P1T0BW` |

---

## 4. Công nghệ sử dụng

* **Hệ điều hành & Ảo hóa:** Ubuntu Server (VMware Workstation), quản lý user/group, script tự động hóa Bash, UFW.
* **Mạng đa máy chủ:** Tailscale Mesh VPN (trên nền tảng WireGuard) cấp IP nội bộ cố định giữa 5 node.
* **Container hóa:** Docker & Docker Compose (`healthcheck`, `restart: unless-stopped`).
* **Cơ sở dữ liệu:** TimescaleDB (PostgreSQL) tại Node 5; SQLite cache cục bộ tại Node 3.
* **AI Local & Machine Learning:**
  * Dự báo định lượng: `LightGBM`, `HistGradientBoostingRegressor`, `Ridge` (scikit-learn), `Holt-Winters Damped` (statsmodels).
  * LLM On-Premise: **Ollama** (`qwen3:4b`) chạy trên GPU máy thật (NVIDIA GeForce GTX 1650) kết nối với VMware Ubuntu qua `OLLAMA_HOST=0.0.0.0:11434`.
* **Giám sát & Cảnh báo:** Prometheus + Node Exporter (`:9100`) + Grafana + Telegram Bot (`t.me/KyvyLinhKienAlertBot`).

---

## 5. Giao diện API & Cơ chế Failover

### API chuẩn hóa chung giữa P3, P4 và Gateway P5
* **Unified Forecast Failover:** `POST /ai/forecast` (Header: `X-API-Key`)
  * Request: `{"mpn", "region", "horizon_days", "history": [{"date", "price_usd", "stock_qty"}], "component_group" (tùy chọn)}`
  * Response: `forecast` (`date`, `price_usd`, `lower`, `upper`), `price_change_pct`, `stockout` (`risk`: `cao`/`trung_binh`/`thap`, `days_to_zero`), `model`, `served_by`, `mode`.
* **Luồng chịu lỗi 2 chiều:**
  * **Khi P3 tắt:** Gateway P5 tự chuyển `POST /ai/forecast` sang **P4**.
  * **Khi P4 tắt:** Gateway P5 tự chuyển `POST /api/v1/ai/nlp-news` và `POST /api/v1/ai/map-mpn` sang **P3**.

### Các Endpoint chính trên hệ thống
* **Node 5 (Gateway & Dashboard):**
  * `POST /api/v1/ingest/market` — Nhận dữ liệu chuẩn hóa từ P1, P2.
  * `GET /api/v1/market/components` — Danh mục các mã linh kiện đã có dữ liệu.
  * `GET /api/v1/market/{mpn}/history` — Lịch sử giá & tồn kho theo khu vực.
  * `GET /api/v1/market/{mpn}/alerts` & `GET /api/v1/market/{mpn}/forecasts` — Cảnh báo & dự báo đã lưu.
* **Node 3 (P3 — AI-1):**
  * `GET /health` & `GET /api/v1/health/deep` — Kiểm tra sống/chết và trạng thái GPU Ollama.
  * `POST /api/v1/forecast/analyze` — Dự báo đa khu vực + Chấm điểm rủi ro + Gợi ý chuyển nguồn + Deep AI 2-Pass.
  * `POST /api/v1/ai/nlp-news` & `POST /api/v1/ai/map-mpn` — Dự phòng khi P4 offline.
  * `GET /api/v1/models` & `GET /api/v1/models/{artifact}` — Đồng bộ trọng số `.joblib`.

---

## 6. Triển khai & Kiểm thử nhanh

### Trên máy thật chạy AI GPU (Windows)
```powershell
setx OLLAMA_HOST "0.0.0.0:11434"
ollama pull qwen3:4b
ollama serve
```

### Trên từng Node Ubuntu Server
```bash
# 1. Cài Tailscale & lấy IP Mesh
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up && tailscale ip -4

# 2. Chạy Node Exporter (để Node 5 giám sát qua Prometheus/Grafana)
TAILSCALE_IP="$(tailscale ip -4)"
sudo docker run -d --name node-exporter --restart unless-stopped \
  --network host --pid host -v /:/host:ro,rslave \
  prom/node-exporter:latest --path.rootfs=/host \
  --web.listen-address="${TAILSCALE_IP}:9100"

# 3. Khởi chạy service của Node (ví dụ tại thư mục dự án P3)
cd ~/CK
cp .env.example .env   # Chỉnh OLLAMA_BASE_URL và API_KEY
sudo docker compose up -d --build
sudo docker compose ps
```

### Kịch bản kiểm thử chính (Demo bảo vệ)
1. **Giám sát đa khu vực:** Truy cập `https://dashboard.kyvydev.software/`, tra cứu `STM32F103C8T6` hoặc `LM2596S-ADJ` để đối chiếu giá/tồn kho giữa `US`, `EU`, `CN`, `VN`.
2. **Dự báo & Cảnh báo Telegram:** Bấm **Tạo dự báo mới** trên web và dùng `/watch <MPN>` trên `t.me/KyvyLinhKienAlertBot` để nhận cảnh báo biến động.
3. **Kiểm thử Failover 2 chiều:** Tắt container P3 -> gọi lại dự báo trên web -> hệ thống tự chuyển sang **Worker P4** mà Database và Dashboard vẫn hoạt động bình thường.
4. **Giám sát hạ tầng:** Xem tab **Giám sát các node** trên Web hoặc Grafana để kiểm tra tình trạng 5 máy chủ Ubuntu theo thời gian thực.
