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

Ví dụ tụ điện bán theo gói 10, giá 2 USD/gói và còn 7 gói thì gửi
`"component_group": "passive", "category": "Tụ điện", "pack_qty": 10, "price_usd": "2.00", "stock_qty": 70`
cùng các trường bắt buộc. API lịch sử trả thêm `unit_price_original` và `unit_price_usd`. Dashboard, dự báo và so sánh biến động dùng giá mỗi đơn vị lẻ. Mỗi nguồn gửi một báo giá đại diện cho mỗi MPN/khu vực/tiền tệ ở mỗi mốc thu thập.

Ngưỡng tồn kho tuyệt đối là dưới 3 đơn vị cho phần cứng PC, dưới 100 cho linh kiện thụ động và từ 10 trở xuống cho các nhóm còn lại. Cảnh báo giảm tồn kho và biến động giá vẫn áp dụng riêng. Bộ lọc danh sách dùng `GET /api/v1/market/components?component_group=passive`.

Với database đang chạy đã áp dụng migration 006, chạy migration 007 trước khi dựng lại API.

```bash
sudo docker compose exec -T db psql -v ON_ERROR_STOP=1 -U market -d market < migrations/007_component_groups_and_packs.sql
```

## JSON mẫu

Hai ví dụ dùng dữ liệu giả lập cho cùng mã `LM2596S-ADJ`. Gửi mỗi JSON bằng một yêu cầu riêng với header `Content-Type: application/json`.

### P1 — Nhà cung cấp quốc tế

```json
{
  "mpn": "LM2596S-ADJ",
  "supplier": "Demo US",
  "region": "US",
  "price_original": "1.25",
  "currency": "USD",
  "price_usd": "1.25",
  "stock_qty": 120,
  "collected_at": "2026-11-29T09:00:00Z"
}
```

### P2 — Cửa hàng Việt Nam

```json
{
  "mpn": "LM2596S-ADJ",
  "supplier": "Demo VN",
  "region": "VN",
  "price_original": "32000",
  "currency": "VND",
  "price_usd": "1.28",
  "stock_qty": 75,
  "collected_at": "2026-11-29T09:00:00Z"
}
```

- Cả tám trường đều bắt buộc. Collector có thể gửi thêm `name` (tên sản phẩm), `category` (nhóm linh kiện) và `image_url` (URL HTTPS của ảnh sản phẩm từ nguồn dữ liệu). Thiếu thông tin này thì giao diện hiển thị mã và biểu tượng linh kiện. Các trường khác ngoài schema vẫn trả `422`.
- `region` nhận `US`, `EU`, `CN`, `JP` hoặc `VN`. `currency` dùng mã ba chữ cái viết hoa.
- Nên gửi giá dưới dạng chuỗi thập phân. Collector tự quy đổi `price_usd` sang USD. `stock_qty` là số nguyên không âm và `collected_at` phải có múi giờ, ví dụ hậu tố `Z`.
- API trả `200` kèm bản ghi đã lưu. Nếu gửi lại cùng `mpn`, `supplier`, `region`, `currency` và `collected_at`, API cập nhật giá và tồn kho của bản ghi đó. Một lần thu thập mới dùng thời điểm thu thập mới.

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

curl -fsS "$BASE_URL/api/v1/market/LM2596S-ADJ/history?limit=10"
```

Mỗi lần nhóm đổi schema, cập nhật README và xuất lại `openapi.json` từ phiên bản Node 5 tương ứng.
