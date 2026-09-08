import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './lib/auth.jsx';
import Layout from './components/Layout.jsx';
import { FullPageMessage, Spinner } from './components/ui.jsx';
import Home from './pages/Home.jsx';
import NewPlan from './pages/NewPlan.jsx';
import PlanDetail from './pages/PlanDetail.jsx';
import SignIn from './pages/SignIn.jsx';
import SignUp from './pages/SignUp.jsx';
import Settings from './pages/Settings.jsx';
import Admin from './pages/Admin.jsx';
import CliAuth from './pages/CliAuth.jsx';
import Share from './pages/Share.jsx';

function Protected({ children }) {
  const { loading, user } = useAuth();
  const location = useLocation();

  if (loading) return <Spinner label="Memuat…" />;
  if (!user) return <Navigate to="/sign-in" replace state={{ from: location.pathname + location.search }} />;
  return children;
}

function AdminOnly({ children }) {
  const { user } = useAuth();
  if (user?.role !== 'admin') {
    return (
      <FullPageMessage
        title="Halaman khusus admin"
        body="Akun kamu tidak punya hak admin di server ini."
        actionLabel="Kembali ke beranda"
        actionTo="/"
      />
    );
  }
  return children;
}

export default function App() {
  const { loading, error } = useAuth();

  if (error && !loading) {
    return (
      <FullPageMessage
        title="Server tidak merespons"
        body={`Pastikan proses Rancang masih berjalan, lalu muat ulang halaman. (${error})`}
      />
    );
  }

  return (
    <Routes>
      {/* Halaman berbagi dibuka tanpa login dan tanpa kerangka aplikasi. */}
      <Route path="/p/:slug" element={<Share />} />

      <Route path="/sign-in" element={<SignIn />} />
      <Route path="/sign-up" element={<SignUp />} />

      <Route
        element={
          <Protected>
            <Layout />
          </Protected>
        }
      >
        <Route path="/" element={<Home />} />
        <Route path="/plan" element={<NewPlan />} />
        <Route path="/plans/:planId" element={<Navigate to="tahap" replace />} />
        <Route path="/plans/:planId/:view" element={<PlanDetail />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/cli-auth" element={<CliAuth />} />
        <Route
          path="/admin"
          element={
            <AdminOnly>
              <Admin />
            </AdminOnly>
          }
        />
      </Route>

      <Route
        path="*"
        element={
          <FullPageMessage
            title="Halaman tidak ditemukan"
            body="Alamat yang kamu buka tidak ada di aplikasi ini."
            actionLabel="Kembali ke beranda"
            actionTo="/"
          />
        }
      />
    </Routes>
  );
}
