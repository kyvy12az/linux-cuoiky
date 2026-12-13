# Node 5 — Tích hợp collector P1/P2

P1 và P2 gửi từng bản ghi giá và tồn kho đến Node 5 qua Tailscale. Dùng địa chỉ do P5 cung cấp thay cho `<IP_TAILSCALE_NODE_5>`. P5 có thể lấy địa chỉ này bằng `tailscale ip -4` trên Ubuntu VM #5.

| Mục đích | API |
| --- | --- |
| Kiểm tra API và kết nối database | `GET /health` |
| Gửi một bản ghi giá và tồn kho | `POST /api/v1/ingest/market` |
| Đọc lịch sử theo mã linh kiện | `GET /api/v1/market/{mpn}/history?limit=100` |
| Thử gọi API bằng Swagger | `GET /docs` |
| Lấy đặc tả OpenAPI từ dịch vụ | `GET /openapi.json` |

## Nhóm linh kiện và quy cách đóng gói

P1/P2 gửi thêm các trường tùy chọn sau qua API ingest hiện tại.

| Trường | Quy ước |
| --- | --- |
| `component_group` | `ics`, `discrete`, `passive`, `sensors_modules`, `optoelectronics`, `electromechanical_connectors`, `pc` |
| `category` | Danh mục chi tiết bằng chữ, ví dụ `Tụ điện`, `Cảm biến nhiệt độ` hoặc `SSD NVMe`. Node 5 suy ra nhóm từ các danh mục nhận diện được nếu thiếu `component_group`. |
| `pack_qty` | Số đơn vị lẻ trong quy cách được báo giá. Mặc định là 1. |
| `price_original`, `price_usd` | Giá của cả quy cách. Nếu nguồn đã cho giá mỗi đơn vị lẻ, gửi `pack_qty: 1`. |
| `stock_qty` | Tổng số đơn vị lẻ còn trong kho, ví dụ 7 gói × 10 cái thì gửi 70. |
| `shops_in_stock` | Số cửa hàng báo còn hàng, chỉ dùng cho `component_group: "pc"`. PC gửi trường này và bỏ `stock_qty`. Không phát cảnh báo tồn kho theo số chiếc cho bản ghi này. |

Ví dụ tụ điện bán theo gói 10, giá 2 USD/gói và còn 7 gói thì gửi
`"component_group": "passive", "category": "Tụ điện", "pack_qty": 10, "price_usd": "2.00", "stock_qty": 70`
cùng các trường bắt buộc. API lịch sử trả thêm `unit_price_original` và `unit_price_usd`. Dashboard, dự báo và so sánh biến động dùng giá mỗi đơn vị lẻ. Mỗi nguồn gửi một báo giá đại diện cho mỗi MPN/khu vực/tiền tệ ở mỗi mốc thu thập.

Ngưỡng tồn kho tuyệt đối là dưới 3 đơn vị cho phần cứng PC, dưới 100 cho linh kiện thụ động và từ 10 trở xuống cho các nhóm còn lại. Cảnh báo giảm tồn kho và biến động giá vẫn áp dụng riêng. Bộ lọc danh sách dùng `GET /api/v1/market/components?component_group=passive`.

Với database đang chạy đã áp dụng migration 006, chạy migration 007 trước khi dựng lại API.

```bash
sudo docker compose exec -T db psql -v ON_ERROR_STOP=1 -U market -d market < migrations/007_component_groups_and_packs.sql
```

Sau khi chạy 007, chạy migration 009 để bật số cửa hàng còn hàng cho phần cứng PC.

```bash
sudo docker compose exec -T db psql -v ON_ERROR_STOP=1 -U market -d market < migrations/009_pc_shops_in_stock.sql
```

Migration 011 bảo đảm cả bảng báo giá và bảng cảnh báo đều nhận `stock_qty = NULL` cùng `shops_in_stock`. Chạy migration này trên database đang sử dụng trước khi ingest bản ghi PC:

```bash
sudo docker compose exec -T db psql -v ON_ERROR_STOP=1 -U market -d market < migrations/011_pc_inventory_alert_columns.sql
```

Ví dụ bản ghi Pricify. Gửi `component_group` là `pc`, `shops_in_stock` là số cửa hàng niêm yết còn hàng, và không gửi `stock_qty`.

```json
{
  "mpn": "KF556C40BB-16",
  "supplier": "Pricify",
  "region": "US",
  "price_original": "89.99",
  "currency": "USD",
  "price_usd": "89.99",
  "shops_in_stock": 4,
  "component_group": "pc",
  "category": "RAM",
  "name": "Kingston Fury 16GB DDR5",
  "collected_at": "2026-12-12T10:00:00Z"
}
```

## Gửi dữ liệu

Gửi dữ liệu sản phẩm thực bằng JSON tới `POST /api/v1/ingest/market` với header `Content-Type: application/json`. Xem schema hiện hành tại `/openapi.json`. Các ví dụ cũ dùng nhà cung cấp demo đã được gỡ bỏ.

- Các trường bắt buộc và tùy chọn được mô tả trong OpenAPI. Collector có thể gửi thêm `name` (tên sản phẩm), `category` (nhóm linh kiện) và `image_url` (URL HTTPS của ảnh sản phẩm từ nguồn dữ liệu). Thiếu thông tin này thì giao diện hiển thị mã và biểu tượng linh kiện. Các trường khác ngoài schema vẫn trả `422`.
- `region` nhận `US`, `EU`, `CN`, `JP` hoặc `VN`. `currency` dùng mã ba chữ cái viết hoa.
- Nên gửi giá dưới dạng chuỗi thập phân. Collector tự quy đổi `price_usd` sang USD. `stock_qty` là số nguyên không âm và `collected_at` phải có múi giờ, ví dụ hậu tố `Z`.
- API trả `200` kèm bản ghi đã lưu. Nếu gửi lại cùng `mpn`, `supplier`, `region`, `currency` và `collected_at`, API cập nhật giá và tồn kho của bản ghi đó. Một lần thu thập mới dùng thời điểm thu thập mới.

## Cảnh báo Telegram theo mã linh kiện

Người dùng có thể tự đăng ký nhận cảnh báo trong bot. Mỗi người chỉ nhận cảnh báo cho các MPN họ theo dõi; `TELEGRAM_CHAT_ID` trong `.env` vẫn là chat mặc định nhận toàn bộ cảnh báo nếu được cấu hình.

1. Trong Telegram, mở bot và gửi `/start`.
2. Gửi `/watch RTX5090` để theo dõi mã (thay bằng MPN đã có trong database).
3. Dùng `/list` để xem mã đang theo dõi hoặc `/unwatch RTX5090` để bỏ theo dõi.
4. Worker nhận các lệnh và gửi cảnh báo khi có bản ghi ingest mới làm vượt ngưỡng.

Trên web, người dùng có thể bấm **Kết nối Telegram** một lần, mở bot và bấm **Start**. Sau khi trang báo đã kết nối, bấm **Theo dõi mã này** tại MPN muốn nhận cảnh báo. Bấm lại nút để bỏ theo dõi. Web dùng một mã liên kết ngẫu nhiên lưu trong trình duyệt; API không yêu cầu người dùng nhập `chat_id`. Liên kết chưa hoàn tất hết hạn sau 15 phút.

Với database đã tồn tại, áp dụng migration mới trước khi dựng API:

```bash
cd ~/linux-cuoiky/linux-cuoiky/node5
sudo docker compose exec -T db psql -v ON_ERROR_STOP=1 -U market -d market < migrations/012_telegram_browser_links.sql
```

Trong `.env`, có thể đặt tên bot để tạo đúng deep link (mặc định là `KyvyLinhKienAlertBot`):

```dotenv
TELEGRAM_BOT_USERNAME=KyvyLinhKienAlertBot
```

Sau đó build lại `api`, `telegram-worker` và PWA để bật luồng liên kết từ web. Giữ `telegram-worker` chạy với profile `telegram` để nhận lệnh `/start link_...` và gửi cảnh báo.

Ngưỡng cảnh báo hiện tại: tồn kho theo ngưỡng của nhóm linh kiện hoặc giảm hơn 50% so với trung bình 7 ngày; số cửa hàng còn hàng của nhóm PC không quá 2 hoặc giảm hơn 50% so với trung bình 7 ngày; giá thay đổi ít nhất 10% so với mốc gần nhất trong 24 giờ–7 ngày. Cảnh báo dự báo cạn kho trong 7 ngày cũng được gửi nếu P3 trả về phân tích tương ứng.

Trên VM đã có database, áp dụng migration mới (không cần xóa volume):

```bash
cd ~/linux-cuoiky/linux-cuoiky/node5
sudo docker compose exec -T db psql -v ON_ERROR_STOP=1 -U market -d market < migrations/010_telegram_subscriptions.sql
```

Đảm bảo `.env` có `TELEGRAM_BOT_TOKEN`. Sau đó dựng lại và khởi động worker:

```bash
sudo docker compose --profile telegram build api telegram-worker
sudo docker compose up -d api
sudo docker compose --profile telegram up -d telegram-worker
sudo docker compose --profile telegram logs -f telegram-worker
```

## OpenAPI và cách kiểm tra

Dùng [openapi.json](./openapi.json) để nhập đặc tả vào Postman hoặc xem schema offline. Khi tích hợp với VM đã triển khai, lấy bản đang phục vụ từ chính Node 5.

```bash
BASE_URL='http://<IP_TAILSCALE_NODE_5>:8000'
curl -fsS "$BASE_URL/openapi.json" -o openapi.json
curl -fsS "$BASE_URL/health"
```

Lưu một JSON mẫu ở trên thành `market-sample.json`, sau đó gửi và đọc lại lịch sử.

```bash
curl -fsS -X POST "$BASE_URL/api/v1/ingest/market" \
  -H 'Content-Type: application/json' \
  --data-binary @market-sample.json

curl -fsS "$BASE_URL/api/v1/market/$MPN/history?limit=10"
```

Mỗi lần nhóm đổi schema, cập nhật README và xuất lại `openapi.json` từ phiên bản Node 5 tương ứng.
