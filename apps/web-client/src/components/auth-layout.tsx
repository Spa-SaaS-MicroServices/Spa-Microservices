import type { ReactNode } from 'react';
import { ArrowUpRight, Flower2, Leaf, LockKeyhole, ShieldCheck, Sparkles } from 'lucide-react';
import { Brand } from './brand';
import { portal } from '../lib/auth';
import { Badge } from './ui/badge';

export function AuthLayout({
  children,
  register = false,
}: {
  children: ReactNode;
  register?: boolean;
}) {
  const admin = portal === 'ADMIN';
  return (
    <div className="auth-page">
      <aside className="auth-story">
        <img className="spa-scene auth-photo" src="/images/spa-wellness.jpg" alt="" />
        <div className="story-top">
          <Brand light compact={admin} />
          <span className="story-security">
            <ShieldCheck size={13} /> Kết nối bảo mật
          </span>
        </div>
        <div className="story-copy">
          <span className="story-eyebrow">
            <span /> {admin ? 'KHÔNG GIAN VẬN HÀNH CHUYÊN NGHIỆP' : 'HÀNH TRÌNH AN TĨNH'}
          </span>
          <h2>
            {admin ? (
              <>
                Chăm sóc tận tâm.
                <br />
                Vận hành tinh gọn.
              </>
            ) : register ? (
              <>
                Chạm đến sự cân bằng.
                <br />
                Bắt đầu từ chính bạn.
              </>
            ) : (
              <>
                Một khoảng lặng,
                <br />
                cho riêng bạn.
              </>
            )}
          </h2>
          <p>
            {admin
              ? 'Không gian làm việc dành cho đội ngũ spa. Kết nối công việc, giữ trọn sự chu đáo trong từng trải nghiệm chăm sóc.'
              : 'Khám phá các spa trên SpaSaaS, tìm dịch vụ phù hợp và quản lý lịch hẹn của bạn tại một nơi.'}
          </p>
          <div className="story-divider" />
          {admin ? (
            <div className="story-features">
              <span>
                <ShieldCheck /> Quyền truy cập theo vai trò
              </span>
              <span>
                <Leaf /> Đồng hành cùng đội ngũ của bạn
              </span>
            </div>
          ) : (
            <div className="story-steps">
              {['Chọn dịch vụ', 'Chọn thời gian', 'Xác nhận lịch', 'Tận hưởng'].map((step, i) => (
                <div key={step}>
                  <b>0{i + 1}</b>
                  <span>{step}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="story-bottom">
          <span>
            <Flower2 size={15} /> An nhiên từ bên trong
          </span>
          <span>
            SPA & WELLNESS <ArrowUpRight size={13} />
          </span>
        </div>
      </aside>
      <main className="auth-main">
        <div className="auth-mobile-brand">
          <Brand compact={admin} />
        </div>
        <div className="auth-form-wrap">
          {admin && (
            <Badge className="mb-6">
              <LockKeyhole size={12} /> CỔNG DÀNH CHO NHÂN SỰ
            </Badge>
          )}
          {children}
          <div className="auth-trust">
            <ShieldCheck size={15} />
            <span>Thông tin được bảo vệ trong suốt phiên làm việc</span>
          </div>
        </div>
        <footer className="auth-footer">
          <span>© {new Date().getFullYear()} SpaSaaS</span>
          <span>
            <Sparkles size={12} /> Chăm sóc từ sự thấu hiểu
          </span>
        </footer>
      </main>
    </div>
  );
}
