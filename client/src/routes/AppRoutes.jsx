import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { SALON_MODE } from '../utils/constants';

const CustomerLayout = lazy(() => import('../layouts/CustomerLayout'));
const BusinessLayout = lazy(() => import('../layouts/BusinessLayout'));
const StaffLayout = lazy(() => import('../layouts/StaffLayout'));
const StaffDayPage = lazy(() => import('../pages/Staff/DayPage'));
const DashboardLayout = lazy(() => import('../layouts/DashboardLayout'));
const AuthLayout = lazy(() => import('../layouts/AuthLayout'));
const LandingPage = lazy(() => import('../pages/Landing/LandingPage'));
const LoginPage = lazy(() => import('../pages/Login/LoginPage'));
const RegisterPage = lazy(() => import('../pages/Register/RegisterPage'));
const AdminPage = lazy(() => import('../pages/Admin/AdminPage'));
const NotFoundPage = lazy(() => import('../pages/NotFound/NotFoundPage'));
const VerifyPage = lazy(() => import('../pages/Verify/VerifyPage'));
const QueueScanPage = lazy(() => import('../pages/Scan/QueueScanPage'));
const PublicBusinessPage = lazy(() => import('../pages/Public/PublicBusinessPage'));
const CustomerDashboardPage = lazy(() => import('../pages/Customer/DashboardPage'));
const CustomerAppointmentsPage = lazy(() => import('../pages/Customer/AppointmentsPage'));
const CustomerQueuePage = lazy(() => import('../pages/Customer/QueuePage'));
const CustomerPaymentPage = lazy(() => import('../pages/Customer/PaymentPage'));
const CustomerNearbyPage = lazy(() => import('../pages/Customer/NearbyPage'));
const CustomerExplorePage = lazy(() => import('../pages/Customer/ExplorePage'));
const CustomerBookPage = lazy(() => import('../pages/Customer/BookPage'));
const CustomerNotificationsPage = lazy(() => import('../pages/Customer/NotificationsPage'));
const CustomerProfilePage = lazy(() => import('../pages/Customer/ProfilePage'));
const BusinessDashboardPage = lazy(() => import('../pages/Business/DashboardPage'));
const BusinessQueuePage = lazy(() => import('../pages/Business/QueuePage'));
const BusinessMessagesPage = lazy(() => import('../pages/Business/MessagesPage'));
const BusinessAnalyticsPage = lazy(() => import('../pages/Business/AnalyticsPage'));
const BusinessReviewsPage = lazy(() => import('../pages/Business/ReviewsPage'));
const BusinessProfilePage = lazy(() => import('../pages/Business/ProfilePage'));
const BusinessBillingPage = lazy(() => import('../pages/Business/BillingPage'));
const BusinessCustomersPage = lazy(() => import('../pages/Business/CustomersPage'));
const BusinessReportsPage = lazy(() => import('../pages/Business/ReportsPage'));
const BusinessInventoryPage = lazy(() => import('../pages/Business/InventoryPage'));
const StaffPerformancePage = lazy(() => import('../pages/Staff/PerformancePage'));

function LoadingSpinner() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC]">
      <div className="w-8 h-8 border-4 border-indigo-200 border-t-indigo-600 rounded-full animate-spin" />
    </div>
  );
}

function ProtectedRoute({ children, roles }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingSpinner />;
  if (!user) return <Navigate to="/login" />;
  const effectiveRole = user.role === 'user' ? 'customer' : user.role;
  if (roles && !roles.includes(effectiveRole)) {
    const redirectPath = effectiveRole === 'business'
      ? '/business/dashboard'
      : effectiveRole === 'staff'
        ? '/staff/day'
        : effectiveRole === 'admin'
          ? '/admin'
          : '/customer/dashboard';
    return <Navigate to={redirectPath} />;
  }
  return children;
}

function HomeRedirect() {
  const { user, loading } = useAuth();
  if (loading) return <LoadingSpinner />;
  if (!user) return <LandingPage />;
  const role = user.role === 'user' ? 'customer' : user.role;
  if (role === 'business') return <Navigate to="/business/dashboard" replace />;
  if (role === 'staff') return <Navigate to="/staff/day" replace />;
  if (role === 'admin') return <Navigate to="/admin" replace />;
  return <Navigate to="/customer/dashboard" replace />;
}

export default function AppRoutes() {
  return (
    <Suspense fallback={<LoadingSpinner />}>
      <Routes>
        <Route path="/" element={<HomeRedirect />} />
        <Route path="/b/:businessId" element={<PublicBusinessPage />} />
        <Route path="/verify/:queueId" element={<VerifyPage />} />
        <Route path="/queue/:queueId/scan" element={<QueueScanPage />} />
        <Route element={<AuthLayout />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
        </Route>

        {/* Customer Routes */}
        <Route element={<ProtectedRoute roles={['customer']}><CustomerLayout /></ProtectedRoute>}>
          <Route path="/customer/dashboard" element={<CustomerDashboardPage />} />
          <Route path="/customer/appointments" element={<CustomerAppointmentsPage />} />
          <Route path="/customer/appointments/:id/pay" element={<CustomerPaymentPage />} />
          <Route path="/customer/queue" element={<CustomerQueuePage />} />
          {/* Phase 7: marketplace routes redirect home in salon mode */}
          <Route path="/customer/nearby" element={SALON_MODE ? <Navigate to="/customer/dashboard" replace /> : <CustomerNearbyPage />} />
          <Route path="/customer/explore" element={SALON_MODE ? <Navigate to="/customer/dashboard" replace /> : <CustomerExplorePage />} />
          <Route path="/customer/book/:businessId" element={<CustomerBookPage />} />
          <Route path="/customer/notifications" element={<CustomerNotificationsPage />} />
          <Route path="/customer/profile" element={<CustomerProfilePage />} />
        </Route>

        {/* Business Routes */}
        <Route element={<ProtectedRoute roles={['business']}><BusinessLayout /></ProtectedRoute>}>
          <Route path="/business/dashboard" element={<BusinessDashboardPage />} />
          <Route path="/business/queue" element={<BusinessQueuePage />} />
          <Route path="/business/billing" element={<BusinessBillingPage />} />
          <Route path="/business/customers" element={<BusinessCustomersPage />} />
          <Route path="/business/reports" element={<BusinessReportsPage />} />
          <Route path="/business/inventory" element={<BusinessInventoryPage />} />
          <Route path="/business/messages" element={<BusinessMessagesPage />} />
          <Route path="/business/analytics" element={<BusinessAnalyticsPage />} />
          <Route path="/business/reviews" element={<BusinessReviewsPage />} />
          <Route path="/business/profile" element={<BusinessProfilePage />} />
          <Route path="/business/notifications" element={<CustomerNotificationsPage />} />
        </Route>

        {/* Staff (barber) Routes */}
        <Route element={<ProtectedRoute roles={['staff']}><StaffLayout /></ProtectedRoute>}>
          <Route path="/staff/day" element={<StaffDayPage />} />
          <Route path="/staff/bills" element={<BusinessBillingPage />} />
          <Route path="/staff/performance" element={<StaffPerformancePage />} />
        </Route>

        {/* Admin Route */}
        <Route element={<ProtectedRoute roles={['admin']}><DashboardLayout /></ProtectedRoute>}>
          <Route path="/admin" element={<AdminPage />} />
        </Route>

        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  );
}
