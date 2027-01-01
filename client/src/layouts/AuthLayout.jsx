import { Outlet, Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import SalonBrand from '../components/layout/SalonBrand';
import { BarberPole, ChairArt } from '../components/public/chrome';

export default function AuthLayout() {
  return (
    <div className="min-h-screen bg-[#0c0a08] flex">
      <div className="hidden lg:flex lg:w-[45%] relative overflow-hidden hero-gradient items-center justify-center p-12">
        <div className="relative z-10 text-center max-w-md">
          <div className="scene-3d relative mx-auto w-[300px] h-[300px]">
            <div className="absolute left-0 top-2"><BarberPole height={210} /></div>
            <ChairArt className="absolute right-0 top-6 w-[230px] h-auto" />
          </div>
          <p className="mt-4">
            <span className="block text-2xl font-extrabold text-zinc-50">Your salon, <span className="gradient-text">your numbers.</span></span>
            <span className="block text-sm text-zinc-400 mt-2 leading-relaxed">
              Collections, dues, regular customers and the live queue — one owner dashboard.
            </span>
          </p>
        </div>
      </div>

      <div className="flex-1 flex items-center justify-center p-6 lg:p-12">
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}
          className="w-full max-w-[420px]">
          <Link to="/" className="lg:hidden inline-block mb-8"><SalonBrand /></Link>
          <Outlet />
        </motion.div>
      </div>
    </div>
  );
}
