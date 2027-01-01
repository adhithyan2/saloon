import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useAuth } from '../../context/AuthContext';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import { HiOutlineMail, HiOutlineLockClosed, HiOutlineEye, HiOutlineEyeOff } from 'react-icons/hi';

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ email: '', password: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await login(form.email, form.password);
      navigate('/owner/dashboard');
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Invalid email or password');
    } finally { setLoading(false); }
  };

  return (
    <div>
      <div className="mb-8">
        <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-amber-400">Businessman login</p>
        <h1 className="mt-1.5 text-2xl font-extrabold text-zinc-50 tracking-tight">Salon owner sign in</h1>
        <p className="text-zinc-400 mt-1.5 text-sm leading-relaxed">
          For the salon owner only — see today&apos;s collections, dues and regular customers.
        </p>
      </div>

      {error && (
        <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }}
          className="bg-red-500/10 border border-red-400/25 text-red-300 text-sm p-3.5 rounded-xl mb-5">
          {error}
        </motion.div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <Input label="Owner email" type="email" placeholder="owner@salon.com" autoComplete="email"
          icon={<HiOutlineMail className="w-4 h-4" />}
          value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
        <div className="relative">
          <Input label="Password" type={showPassword ? 'text' : 'password'} placeholder="Enter your password"
            autoComplete="current-password"
            icon={<HiOutlineLockClosed className="w-4 h-4" />}
            value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
          <button type="button" onClick={() => setShowPassword(!showPassword)} aria-label="Show or hide password"
            className="absolute right-3 top-[34px] text-zinc-500 hover:text-amber-300 transition-colors">
            {showPassword ? <HiOutlineEyeOff className="w-4 h-4" /> : <HiOutlineEye className="w-4 h-4" />}
          </button>
        </div>
        <div className="pt-2">
          <Button type="submit" fullWidth size="lg" variant="gradient" disabled={loading}>
            {loading ? 'Signing in…' : 'Sign in to dashboard'}
          </Button>
        </div>
      </form>

      <div className="mt-7 rounded-2xl border border-amber-400/15 bg-amber-400/[0.06] px-4 py-3.5 text-center">
        <p className="text-sm text-zinc-300 font-semibold">Booking a haircut?</p>
        <p className="text-xs text-zinc-500 mt-0.5">Customers don&apos;t need an account or password.</p>
        <Link to="/book" className="mt-2 inline-block text-sm font-bold text-amber-300 hover:text-amber-200">
          Book without login →
        </Link>
      </div>
    </div>
  );
}
