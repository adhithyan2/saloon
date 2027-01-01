import { Outlet, useNavigate, Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import Container from '../components/ui/Container';
import { HiOutlineLogout } from 'react-icons/hi';

// Phase 2: focused barber shell — day view only, no owner navigation.
export default function StaffLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-[#09090b]">
      <header className="sticky top-0 z-40 bg-white/90 dark:bg-zinc-900/90 backdrop-blur border-b border-zinc-100 dark:border-zinc-800">
        <div className="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img src="/queuebook-logo.png" alt="QueueBook" className="h-8 w-auto object-contain bg-white rounded-lg px-2 py-1" />
            <div className="min-w-0">
              <p className="text-sm font-bold text-zinc-900 dark:text-zinc-100 truncate">{user?.name || 'Staff'}</p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">My Day</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link to="/staff/day" className={`h-9 px-3 rounded-xl text-xs font-semibold flex items-center ${location.pathname === '/staff/day' ? 'bg-primary/10 text-primary' : 'text-zinc-500 dark:text-zinc-400'}`}>My Day</Link>
            <Link to="/staff/bills" className={`h-9 px-3 rounded-xl text-xs font-semibold flex items-center ${location.pathname === '/staff/bills' ? 'bg-primary/10 text-primary' : 'text-zinc-500 dark:text-zinc-400'}`}>My Bills</Link>
            <Link to="/staff/performance" className={`h-9 px-3 rounded-xl text-xs font-semibold flex items-center ${location.pathname === '/staff/performance' ? 'bg-primary/10 text-primary' : 'text-zinc-500 dark:text-zinc-400'}`}>My Performance</Link>
          </div>
          <button
            onClick={handleLogout}
            className="flex items-center gap-2 h-9 px-3 rounded-xl text-xs font-semibold text-zinc-500 hover:text-red-500 hover:bg-red-50 dark:text-zinc-400 dark:hover:text-red-400 dark:hover:bg-red-500/10 transition-colors"
          >
            <HiOutlineLogout className="w-4 h-4" /> Logout
          </button>
        </div>
      </header>
      <Container className="py-8 max-w-5xl">
        <main className="space-y-8">
          <Outlet />
        </main>
      </Container>
    </div>
  );
}
