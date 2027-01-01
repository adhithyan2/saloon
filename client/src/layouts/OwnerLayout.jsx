import { useState } from 'react';
import { Outlet } from 'react-router-dom';
import OwnerSidebar from '../components/layout/OwnerSidebar';
import Navbar from '../components/layout/Navbar';
import Container from '../components/ui/Container';

export default function OwnerLayout() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  return (
    <div className="min-h-screen bg-[#0c0a08] text-zinc-100">
      <OwnerSidebar mobileOpen={mobileOpen} onMobileClose={() => setMobileOpen(false)} sidebarCollapsed={sidebarCollapsed} />
      <Navbar onMenuClick={() => setMobileOpen(true)} onToggleSidebar={() => setSidebarCollapsed((p) => !p)} />
      <div
        className={`pt-20 transition-[margin] duration-300 ease-in-out ${sidebarCollapsed ? 'lg:ml-0' : 'lg:ml-[240px]'}`}
      >
        <Container className="py-6 sm:py-8">
          <main className="space-y-8 min-w-0">
            <Outlet />
          </main>
        </Container>
      </div>
    </div>
  );
}
