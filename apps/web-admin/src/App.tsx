import { useEffect, useState } from 'react';
import { navigate, portal, session, useAuth } from './lib/auth';
import { featureRoutes, matchRoute } from './lib/routes';
import { routeLabels } from './lib/navigation';
import './styles.css';

export function App() {
  const { user, loading, error } = useAuth();
  const [path, setPath] = useState(location.pathname);
  const [logoutError, setLogoutError] = useState('');
  useEffect(() => {
    const listener = () => setPath(location.pathname);
    window.addEventListener('popstate', listener);
    return () => window.removeEventListener('popstate', listener);
  }, []);
  const match = matchRoute(path);
  const protectedPage = path === '/' ? portal === 'ADMIN' : match && !match.route.public;
  useEffect(() => {
    if (!loading && !user && protectedPage)
      navigate(`/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`);
  }, [loading, user, protectedPage]);
  useEffect(() => {
    if (!loading && user && portal === 'ADMIN' && path === '/') {
      const destination = {
        SUPER_ADMIN: '/',
        TENANT_OWNER: '/catalog/branches',
        BRANCH_MANAGER: '/booking/calendar',
        RECEPTIONIST: '/booking/calendar',
        STAFF: '/my-schedule',
        CUSTOMER: '/',
      }[user.role];
      if (destination !== '/' && matchRoute(destination)) navigate(destination);
    }
  }, [loading, user, path]);
  async function logout() {
    try {
      await session.logout();
      navigate('/login');
    } catch (error) {
      setLogoutError((error as Error).message);
      navigate('/login');
    }
  }
  const visibleRoutes = featureRoutes.filter(
    (route) =>
      !route.public && !route.path.includes(':') && user && route.roles.includes(user.role),
  );
  let content;
  if (loading) content = <p role="status">Đang kiểm tra phiên đăng nhập…</p>;
  else if (error && !user && protectedPage)
    content = (
      <section className="auth-card">
        <h1>Chưa thể kết nối</h1>
        <p role="alert">{error}</p>
        <button onClick={() => location.reload()}>Thử lại</button>
        <p>
          <a href="/login">Đăng nhập</a>
        </p>
      </section>
    );
  else if (protectedPage && !user) content = <p role="status">Đang chuyển đến đăng nhập…</p>;
  else if (match && !match.route.public && user && !match.route.roles.includes(user.role))
    content = (
      <section className="auth-card">
        <h1>Không có quyền truy cập</h1>
        <p>Vai trò của bạn không được mở trang này.</p>
        <a href="/">Về trang chính</a>
      </section>
    );
  else if (match) content = match.route.render(match.params);
  else if (path === '/')
    content = (
      <section className="auth-card">
        <p className="eyebrow">SPA MICROSERVICE</p>
        <h1>{portal === 'ADMIN' ? 'Phiên làm việc' : 'Chăm sóc theo cách của bạn'}</h1>
        {user ? (
          <>
            <p>
              Đã đăng nhập: <strong>{user.email}</strong>
            </p>
            <p className="muted">
              {user.tenantId
                ? 'Bạn đang làm việc trong phạm vi spa được phân quyền.'
                : 'Tài khoản của bạn đã sẵn sàng.'}
            </p>
            {visibleRoutes.length === 0 && (
              <p>Các màn nghiệp vụ sẽ xuất hiện khi module được tích hợp.</p>
            )}
          </>
        ) : (
          <>
            <p>Đăng nhập để quản lý hồ sơ và sử dụng dịch vụ.</p>
            <a className="button" href="/login">
              Đăng nhập
            </a>
          </>
        )}
      </section>
    );
  else
    content = (
      <section className="auth-card">
        <h1>Không tìm thấy trang</h1>
        <a href="/">Về trang chính</a>
      </section>
    );
  return (
    <>
      <header>
        <a className="brand" href="/">
          Serenity <span>SPA</span>
        </a>
        <nav aria-label="Điều hướng chính">
          {visibleRoutes.map((route) => (
            <a key={route.path} href={route.path}>
              {routeLabels[route.path] ?? 'Mở trang'}
            </a>
          ))}
          {user ? (
            <button className="secondary" onClick={logout}>
              Đăng xuất
            </button>
          ) : (
            <a href="/login">Đăng nhập</a>
          )}
        </nav>
      </header>
      <main>
        {logoutError && (
          <p className="error" role="alert">
            Đã thoát trên trình duyệt. {logoutError}
          </p>
        )}
        {content}
      </main>
      <footer>Serenity · Chăm sóc từ sự thấu hiểu</footer>
    </>
  );
}
