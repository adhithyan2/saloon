import { HiOutlineScissors } from 'react-icons/hi2';
import { SALON_NAME } from '../../utils/constants';

/** Salon brand mark — name comes from VITE_SALON_NAME. */
export default function SalonBrand({ className = '' }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <span className="w-8 h-8 rounded-lg gradient-primary flex items-center justify-center flex-shrink-0">
        <HiOutlineScissors className="w-4 h-4" />
      </span>
      <span className="font-extrabold tracking-tight truncate text-zinc-50">{SALON_NAME}</span>
    </span>
  );
}
