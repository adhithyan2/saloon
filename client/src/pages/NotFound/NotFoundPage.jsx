import { Link } from 'react-router-dom';
import { HiOutlineScissors } from 'react-icons/hi2';

export default function NotFoundPage() {
  return (
    <div className="min-h-screen bg-[#0c0a08] flex items-center justify-center p-4">
      <div className="glass-card rounded-[28px] p-9 max-w-sm w-full text-center">
        <span className="inline-flex w-14 h-14 rounded-2xl gradient-primary items-center justify-center">
          <HiOutlineScissors className="w-7 h-7" />
        </span>
        <h1 className="mt-4 text-xl font-extrabold text-zinc-50">Page not found</h1>
        <p className="text-sm text-zinc-400 mt-1.5">This chair is empty. Head back and book your haircut.</p>
        <Link to="/book" className="mt-6 inline-flex px-6 py-3 rounded-2xl gradient-primary font-bold hover:brightness-110 transition">
          Book a haircut
        </Link>
        <Link to="/" className="mt-3 block text-sm font-semibold text-amber-300">Go to home</Link>
      </div>
    </div>
  );
}
