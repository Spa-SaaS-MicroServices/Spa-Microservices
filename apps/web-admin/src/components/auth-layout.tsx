import type { ReactNode } from 'react';
import { ArrowUpRight, Flower2, Leaf, LockKeyhole, ShieldCheck, Sparkles } from 'lucide-react';
import { Brand } from './brand';
import { portal } from '../lib/auth';
import { Badge } from './ui/badge';

function SpaScene() {
  return (
    <svg
      className="spa-scene"
      viewBox="0 0 640 1000"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="wall" x2="1" y2="1">
          <stop stopColor="#778e7a" />
          <stop offset="1" stopColor="#152f29" />
        </linearGradient>
        <linearGradient id="arch" x2="0" y2="1">
          <stop stopColor="#9eae8d" />
          <stop offset="1" stopColor="#2c4f40" />
        </linearGradient>
        <linearGradient id="bed" x2="1" y2="1">
          <stop stopColor="#b0b7a1" />
          <stop offset="1" stopColor="#718d76" />
        </linearGradient>
      </defs>
      <rect width="640" height="1000" fill="url(#wall)" />
      <path d="M120 1000V245a200 200 0 01400 0v755" fill="url(#arch)" />
      <path d="M155 1000V255a165 165 0 01330 0v745" fill="#284d3d" />
      <path d="M195 1000V270a125 125 0 01250 0v730" fill="#496c52" />
      <path d="M210 1000V280a110 110 0 01220 0v720" fill="#233d31" />
      <g opacity=".15" stroke="#edf4d6" strokeWidth="4">
        {Array.from({ length: 12 }, (_, i) => (
          <path key={i} d={`M${228 + i * 16} 200v700`} />
        ))}
      </g>
      <path d="M0 815l335-190 305 180v195H0z" fill="#263d31" />
      <path d="M62 757l303-149 250 129-307 165z" fill="url(#bed)" />
      <path d="M62 757v73l246 163v-91z" fill="#496a52" />
      <path d="M308 902v91l307-169v-87z" fill="#324e3e" />
      <path d="M115 730l62-32 245 131-64 36z" fill="#dae0c9" opacity=".65" />
      <ellipse cx="420" cy="681" rx="51" ry="17" fill="#b9c5a9" opacity=".7" />
      <g fill="#41694b">
        <path d="M60 800q36-260-35-420 120 88 35 420" />
        <path d="M60 700q-94-160-60-254 88 65 60 254" />
        <path d="M60 730q80-194 153-222-26 149-153 222" />
        <path d="M570 540q-60-190 11-320 52 160-11 320" />
        <path d="M570 470q-131-99-134-212 110 46 134 212" />
        <path d="M570 490q70-144 117-150-2 105-117 150" />
      </g>
      <rect width="640" height="1000" fill="#003d36" opacity=".45" />
    </svg>
  );
}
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
        <SpaScene />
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
              : 'Tái tạo năng lượng, nuôi dưỡng thân tâm. Trải nghiệm chăm sóc được cá nhân hóa trong một không gian an yên.'}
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
          <span>© {new Date().getFullYear()} An Nhiên Spa</span>
          <span>
            <Sparkles size={12} /> Chăm sóc từ sự thấu hiểu
          </span>
        </footer>
      </main>
    </div>
  );
}
