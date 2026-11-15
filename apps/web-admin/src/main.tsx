import { createRoot } from 'react-dom/client';
createRoot(document.getElementById('root')!).render(
  <main style={{ fontFamily: 'system-ui', maxWidth: 760, margin: '80px auto', padding: 24 }}>
    <h1>Spa Microservice — Quản trị spa</h1>
    <p>Bộ khung đã khởi động. Chưa triển khai màn hình nghiệp vụ.</p>
    <p>Đọc docs/03-web-apps.md và contract trước khi làm feature.</p>
    <a href="http://localhost:3000/health">Kiểm tra gateway local</a>
  </main>,
);
