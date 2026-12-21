# MCW Edge CDN & Release Distribution Hub

Hạ tầng phân phối tệp tải xuống tốc độ cao cho **MCW Launcher** trên nền tảng **Cloudflare Pages & Edge Functions**, ưu tiên **MCW Launcher: Rust Edition** (bản chính) và duy trì đầy đủ tương thích cho **MCW Launcher (Python)** cùng kênh Hotfix cũ.

---

## Tính Năng Chính
1. **Phân phối kép Rust Edition (Primary) & Python Legacy**:
   - `GET /releases/catalog.json`: Trả về manifest hợp nhất giữa `editions.rust` (`mahiru7229/mcw-launcher-rust`) và `editions.python` (`mahiru7229/mcw-launcher`), đồng bộ tự động với GitHub Releases và fallback tĩnh an toàn.
   - `GET /releases/rust/manifest.json` & `GET /releases/rust/:tag/:filename`: Kênh phân phối chính cho **MCW Launcher: Rust Edition**.
   - `GET /releases/manifest.json` & `GET /releases/:tag/:filename`: Kênh tương thích ngược 100% cho **MCW Launcher Python** (`v1.8.x`).
2. **Edge Cache Proxy**:
   - Cache 30 ngày (`immutable`) tại Edge PoP cho các tệp release và hỗ trợ HTTP Range requests (`bytes=...`) để tăng tốc tải / resume download.
3. **Kênh Hotfix Python (`/hotfixes/manifest.json`) & Health Check (`/health`)**:
   - Giữ nguyên kênh hotfix vi mô cho Python 1.8.x và trạng thái PoP/latency thời gian thực tại `/health`.

---

## Triển Khai Cloudflare Pages

```powershell
# Chạy thử nghiệm local
npx wrangler pages dev public

# Deploy lên Cloudflare Pages
npx wrangler pages deploy public --project-name=mcw-download
```

---

## Danh Mục API Endpoints

| Route | Mục đích |
|---|---|
| `GET /releases/catalog.json` | Manifest hợp nhất cả 2 phiên bản Rust + Python |
| `GET /releases/rust/manifest.json` | Manifest đồng bộ GitHub cho Rust Edition |
| `GET /releases/rust/:tag/:filename` | Proxy & Edge Cache tệp release của Rust Edition |
| `GET /releases/manifest.json` | Manifest cho Python Legacy (tương thích ngược) |
| `GET /releases/:tag/:filename` | Proxy & Edge Cache tệp release của Python Legacy |
| `GET /hotfixes/manifest.json` | Manifest bản vá hotfix cho Python 1.8.x |
| `GET /tournament/manifest.json` | Manifest chính thức cho tab **Tournament** (MC Championship) |
| `GET /tournament/files/:filename` | Tệp mod / resource pack giải đấu (cache 30 ngày `immutable`) |
| `GET /health` | Kiểm tra trạng thái Node Cloudflare Edge và độ trễ |
