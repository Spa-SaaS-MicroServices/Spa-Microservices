import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CircleAlert,
  Leaf,
  LogOut,
  Menu,
  ShieldCheck,
  UserRound,
  X,
} from 'lucide-react';
import { navigate, portal, session, useAuth } from './lib/auth';
import { featureRoutes, matchRoute } from './lib/routes';
import { routeLabels } from './lib/navigation';
import { Brand } from './components/brand';
import { Alert } from './components/ui/alert';
import { Badge } from './components/ui/badge';
import { Button } from './components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './components/ui/card';
import { Skeleton } from './components/ui/skeleton';
import './styles.css';
const roleLabels = {
  SUPER_ADMIN: 'Quản trị hệ thống',
  TENANT_OWNER: 'Chủ spa',
  BRANCH_MANAGER: 'Quản lý chi nhánh',
  RECEPTIONIST: 'Lễ tân',
  STAFF: 'Kỹ thuật viên',
  CUSTOMER: 'Khách hàng',
};
export function App() {
  const { user, loading, error } = useAuth();
  const [path, setPath] = useState(location.pathname);
  const [logoutError, setLogoutError] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuToggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const listen = () => {
      setPath(location.pathname);
      setMenuOpen(false);
    };
    window.addEventListener('popstate', listen);
    return () => window.removeEventListener('popstate', listen);
  }, []);
  const match = matchRoute(path);
  const protectedPage = path === '/' ? portal === 'ADMIN' : match && !match.route.public;
  useEffect(() => {
    if (!loading && !user && protectedPage)
      navigate(`/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`);
  }, [loading, user, protectedPage]);
  useEffect(() => {
    if (!loading && user && portal === 'ADMIN' && path === '/') {
      const target = {
        SUPER_ADMIN: '/platform',
        TENANT_OWNER: '/platform/workspace',
        BRANCH_MANAGER: '/booking/calendar',
        RECEPTIONIST: '/booking/calendar',
        STAFF: '/my-schedule',
        CUSTOMER: '/',
      }[user.role];
      if (target !== '/' && matchRoute(target)) navigate(target);
    }
  }, [loading, user, path]);
  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await session.logout();
      navigate('/login');
    } catch (error) {
      setLogoutError((error as Error).message);
      navigate('/login');
    } finally {
      setLoggingOut(false);
    }
  }
  if (loading)
    return (
      <main className="loading-screen">
        <Brand compact={portal === 'ADMIN'} />
        <div role="status" className="loading-card">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="mt-5 h-4 w-72" />
          <p>Đang kiểm tra phiên đăng nhập…</p>
        </div>
      </main>
    );
  if (match?.route.public && (path === '/login' || path === '/register'))
    return (
      <>
        {logoutError && (
          <Alert variant="destructive" className="logout-notice">
            <CircleAlert />
            <span>Đã thoát trên trình duyệt. {logoutError}</span>
          </Alert>
        )}
        {match.route.render(match.params)}
      </>
    );
  const visible = featureRoutes.filter(
    (route) =>
      !route.public && !route.path.includes(':') && user && route.roles.includes(user.role),
  );
  let content;
  if (error && !user && protectedPage)
    content = (
      <Card className="status-card">
        <CardHeader>
          <CardTitle>Chưa thể kết nối</CardTitle>
          <CardDescription>{error}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button onClick={() => location.reload()}>Thử lại</Button>
          <Button variant="ghost" asChild>
            <a href="/login">Đăng nhập</a>
          </Button>
        </CardContent>
      </Card>
    );
  else if (protectedPage && !user) content = <p role="status">Đang chuyển đến đăng nhập…</p>;
  else if (match && !match.route.public && user && !match.route.roles.includes(user.role))
    content = (
      <Card className="status-card">
        <CardHeader>
          <ShieldCheck className="mb-3 size-9 text-primary" />
          <CardTitle>Không có quyền truy cập</CardTitle>
          <CardDescription>Vai trò hiện tại của bạn không được mở trang này.</CardDescription>
        </CardHeader>
      </Card>
    );
  else if (match) content = match.route.render(match.params);
  else if (path === '/')
    content = (
      <div className="welcome-page">
        <Badge>
          <Leaf size={12} />{' '}
          {portal === 'ADMIN' ? 'KHÔNG GIAN LÀM VIỆC' : 'CHĂM SÓC TỪ SỰ THẤU HIỂU'}
        </Badge>
        <h1>{user ? 'Chào mừng bạn trở lại.' : 'Dành một chút an yên cho chính mình.'}</h1>
        <p>
          {user
            ? 'Tài khoản của bạn đã sẵn sàng. Mỗi trải nghiệm chu đáo bắt đầu từ sự kết nối.'
            : 'Tạo tài khoản hoặc đăng nhập để quản lý hồ sơ và bắt đầu hành trình chăm sóc của bạn.'}
        </p>
        {user ? (
          <Card className="session-card">
            <CardHeader>
              <div className="section-title">
                <span className="section-icon">
                  <UserRound />
                </span>
                <div>
                  <CardTitle>Thông tin tài khoản</CardTitle>
                  <CardDescription>{user.email}</CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <dl className="session-details">
                <div>
                  <dt>Vai trò</dt>
                  <dd>{roleLabels[user.role]}</dd>
                </div>
                <div>
                  <dt>Phiên đăng nhập</dt>
                  <dd>
                    <Badge>
                      <ShieldCheck size={12} /> Đang hoạt động
                    </Badge>
                  </dd>
                </div>
              </dl>
              {user.role === 'CUSTOMER' && (
                <Button className="mt-6 w-full" asChild>
                  <a href="/profile">
                    Quản lý hồ sơ <ArrowRight />
                  </a>
                </Button>
              )}
            </CardContent>
          </Card>
        ) : (
          <div className="welcome-actions">
            <Button asChild>
              <a href="/login">
                Đăng nhập <ArrowRight />
              </a>
            </Button>
            <Button variant="outline" asChild>
              <a href="/register">Tạo tài khoản</a>
            </Button>
          </div>
        )}
      </div>
    );
  else
    content = (
      <Card className="status-card">
        <CardHeader>
          <CardTitle>Không tìm thấy trang</CardTitle>
          <CardDescription>Đường dẫn này chưa có trong không gian của bạn.</CardDescription>
        </CardHeader>
      </Card>
    );
  const adminWorkspace = Boolean(user && portal === 'ADMIN');
  return (
    <div className={adminWorkspace ? 'site-shell admin-workspace' : 'site-shell'}>
      <header
        className="site-header"
        data-menu-open={menuOpen || undefined}
        onKeyDown={(event) => {
          if (menuOpen && event.key === 'Escape') {
            setMenuOpen(false);
            menuToggle.current?.focus();
          }
        }}
      >
        <div className="site-header-inner">
          {adminWorkspace && (
            <Button
              ref={menuToggle}
              className="admin-menu-toggle"
              variant="outline"
              size="icon"
              aria-label="Menu điều hướng"
              aria-controls="admin-sidebar"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              {menuOpen ? <X /> : <Menu />}
            </Button>
          )}
          <Brand compact={portal === 'ADMIN'} href={adminWorkspace ? null : '/'} />
          <div id="admin-sidebar" className="site-sidebar-panel">
            <nav id="admin-menu" aria-label="Điều hướng chính">
              {visible.map((route) => (
                <a
                  key={route.path}
                  href={route.path}
                  className={path === route.path ? 'nav-link active' : 'nav-link'}
                  aria-current={path === route.path ? 'page' : undefined}
                  onClick={(event) => {
                    if (
                      event.button !== 0 ||
                      event.ctrlKey ||
                      event.metaKey ||
                      event.shiftKey ||
                      event.altKey
                    )
                      return;
                    event.preventDefault();
                    setMenuOpen(false);
                    navigate(route.path);
                  }}
                >
                  {route.path === '/profile' && <UserRound size={16} />}
                  <span>{routeLabels[route.path] ?? 'Mở trang'}</span>
                </a>
              ))}
            </nav>
            <div className="header-account">
              {user ? (
                <>
                  <span className="header-role">{roleLabels[user.role]}</span>
                  <Button variant="ghost" size="sm" disabled={loggingOut} onClick={logout}>
                    <LogOut size={15} />
                    <span>{loggingOut ? 'Đang thoát…' : 'Đăng xuất'}</span>
                  </Button>
                </>
              ) : (
                <Button size="sm" asChild>
                  <a href="/login">
                    Đăng nhập <ArrowRight />
                  </a>
                </Button>
              )}
            </div>
          </div>
        </div>
      </header>
      <main className="site-main">{content}</main>
      <footer className="site-footer">
        <Brand compact={portal === 'ADMIN'} href={adminWorkspace ? null : '/'} />
        <p>Chăm sóc tận tâm, an nhiên mỗi ngày.</p>
        <span>© {new Date().getFullYear()} SpaSaaS</span>
      </footer>
    </div>
  );
}
