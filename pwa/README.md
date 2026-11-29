# Giám sát linh kiện

Dashboard tiếng Việt theo dõi giá và tồn kho linh kiện điện tử. Preview mặc định dùng dữ liệu mô phỏng cho `LM2596S-ADJ` ở US và VN.

## Chạy local

```sh
bun install
bun run dev
```

## Dữ liệu mô phỏng và API

Tạo `.env.local` từ `.env.example`.

- `VITE_USE_MOCK=true`: dùng dữ liệu mô phỏng có sẵn.
- `VITE_USE_MOCK=false`: gọi `GET /api/v1/market/{mpn}/history?limit=500`.
- `VITE_API_BASE_URL`: địa chỉ gốc của API FastAPI; để trống để gọi cùng origin.

Khi chạy Vite và FastAPI trên cùng máy, để trống `VITE_API_BASE_URL`. Vite chuyển tiếp truy vấn lịch sử đến FastAPI ở cổng 8000.

```env
VITE_USE_MOCK=false
VITE_API_BASE_URL=
```

Biểu đồ dùng bản ghi cuối mỗi ngày UTC của từng nhà cung cấp trong mỗi khu vực. Ngày thiếu dữ liệu được để trống. Bảng tóm tắt vẫn hiện giờ thu thập của từng bản ghi.

## Triển khai trên Ubuntu VM #5

Từ thư mục `pwa`, chạy bản Node.js dành cho VM. Đặt `VITE_USE_MOCK=true` khi demo dữ liệu mẫu hoặc `false` khi đọc FastAPI trên cùng VM. Các biến Vite được đọc lúc build.

```sh
bun install --frozen-lockfile
NODE5_BUILD=1 VITE_USE_MOCK=false VITE_API_BASE_URL= bun run build
HOST=127.0.0.1 PORT=3000 node dist/server/index.mjs
```

Với Nginx và Tailscale đã cài, mở terminal khác và chạy các lệnh sau từ `pwa`. FastAPI của Node 5 chạy ở cổng 8000. Nginx chuyển tiếp đường dẫn lịch sử đến FastAPI và phục vụ dashboard qua cùng origin.

```sh
sudo install -m 644 deploy/node5.nginx.conf /etc/nginx/conf.d/node5-pwa.conf
sudo nginx -t
sudo systemctl reload nginx
curl -fsS http://127.0.0.1:8080/manifest.webmanifest
curl -fsS http://127.0.0.1:8080/sw.js -o /tmp/node5-sw.js
curl -fsS 'http://127.0.0.1:8080/api/v1/market/LM2596S-ADJ/history?limit=10'
sudo tailscale serve --bg http://127.0.0.1:8080
```

Mở URL HTTPS do Tailscale Serve in ra trên điện thoại đã kết nối cùng tailnet. Thử cài từ menu Chrome trên Android hoặc **Chia sẻ → Thêm vào màn hình chính** trong Safari trên iPhone. Sau lần mở online thành công, thử mở lại offline. Giao diện có thể dùng bộ nhớ đệm, còn API lịch sử cần kết nối để tải dữ liệu mới.
