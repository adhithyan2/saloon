import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

const OwnerLayout = lazy(() => import('../layouts/OwnerLayout'));
const AuthLayout = lazy(() => import('../layouts/AuthLayout'));
const HomePage = lazy(() => import('../pages/Home/HomePage'));
const BookPage = lazy(() => import('../pages/Guest/BookPage'));
const StylesPage = lazy(() => import('../pages/Guest/StylesPage'));
const StyleFinderPage = lazy(() => import('../pages/Guest/StyleFinderPage'));
const TrackPage = lazy(() => import('../pages/Guest/TrackPage'));
const LoginPage = lazy(() => import('../pages/Login/LoginPage'));
const NotFoundPage = lazy(() => import('../pages/NotFound/NotFoundPage'));
const OwnerDashboardPage = lazy(() => import('../pages/Owner/DashboardPage'));
const OwnerQueuePage = lazy(() => import('../pages/Owner/QueuePage'));
const OwnerMessagesPage = lazy(() => import('../pages/Owner/MessagesPage'));
const OwnerReviewsPage = lazy(() => import('../pages/Owner/ReviewsPage'));
const OwnerProfilePage = lazy(() => import('../pages/Owner/ProfilePage'));
const OwnerBillingPage = lazy(() => import('../pages/Owner/BillingPage'));
const OwnerCustomersPage = lazy(() => import('../pages/Owner/CustomersPage'));
const OwnerReportsPage = lazy(() => import('../pages/Owner/ReportsPage'));
const OwnerInventoryPage = lazy(() => import('../pages/Owner/InventoryPage'));

function LoadingSpinner() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-[#0c0a08]">
      <div className="w-8 h-8 border-4 border-amber-400/20 border-t-amber-400 rounded-full animate-spin" />
    </div>
  );
}

/** Owner-only guard. Guests are never sent here — public pages are open. */
function OwnerRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingSpinner />;
  if (!user || (user.role && user.role !== 'owner')) return <Navigate to="/login" replace />;
  return children;
}

export default function AppRoutes() {
  return (
    <Suspense fallback={<LoadingSpinner />}>
      <Routes>
        {/* Public — customers, no login */}
        <Route path="/" element={<HomePage />} />
        <Route path="/salon" element={<Navigate to="/" replace />} />
        <Route path="/styles" element={<StylesPage />} />
        <Route path="/styles/find" element={<StyleFinderPage />} />
        <Route path="/book" element={<BookPage />} />
        <Route path="/track/:queueId" element={<TrackPage />} />

        {/* Owner login only */}
        <Route element={<AuthLayout />}>
          <Route path="/login" element={<LoginPage />} />
        </Route>

        {/* Salon owner (businessman) area */}
        <Route element={<OwnerRoute><OwnerLayout /></OwnerRoute>}>
          <Route path="/owner" element={<Navigate to="/owner/dashboard" replace />} />
          <Route path="/owner/dashboard" element={<OwnerDashboardPage />} />
          <Route path="/owner/queue" element={<OwnerQueuePage />} />
          <Route path="/owner/billing" element={<OwnerBillingPage />} />
          <Route path="/owner/customers" element={<OwnerCustomersPage />} />
          <Route path="/owner/reports" element={<OwnerReportsPage />} />
          <Route path="/owner/inventory" element={<OwnerInventoryPage />} />
          <Route path="/owner/messages" element={<OwnerMessagesPage />} />
          <Route path="/owner/reviews" element={<OwnerReviewsPage />} />
          <Route path="/owner/profile" element={<OwnerProfilePage />} />
        </Route>

        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  );
}
