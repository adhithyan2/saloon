import { Link } from 'react-router-dom';
import { HiOutlineArrowRight, HiOutlineSparkles } from 'react-icons/hi2';
import { PublicHeader, PublicFooter, SectionTitle } from '../../components/public/chrome';
import StyleGallery, { useStyles } from '../../components/public/StyleGallery';

export default function StylesPage() {
  const { styles, loading } = useStyles();

  return (
    <div className="min-h-screen bg-[#0c0a08] text-zinc-100">
      <PublicHeader />
      <main className="max-w-6xl mx-auto px-4 sm:px-5 py-12 sm:py-16">
        <SectionTitle
          eyebrow="Style explorer"
          title="Find your next look"
          sub="Tap any style to see it up close. Book it, and the photo goes straight to your barber with your token — no explaining, just show and cut."
        />

        {loading ? (
          <div className="py-20 flex justify-center">
            <div className="w-8 h-8 border-2 border-amber-400/25 border-t-amber-400 rounded-full animate-spin" />
          </div>
        ) : styles.length === 0 ? (
          <p className="text-sm text-zinc-500 py-10 text-center">
            Styles are loading soon — meanwhile you can still{' '}
            <Link to="/book" className="font-semibold text-amber-300">book a haircut</Link>.
          </p>
        ) : (
          <StyleGallery styles={styles} />
        )}

        <div className="mt-12 glass-card rounded-[28px] p-6 sm:p-8 flex flex-col sm:flex-row items-center gap-5 justify-between">
          <div className="flex items-center gap-4">
            <span className="w-12 h-12 rounded-2xl gradient-primary flex items-center justify-center flex-shrink-0">
              <HiOutlineSparkles className="w-6 h-6" />
            </span>
            <div>
              <h2 className="font-extrabold text-lg text-zinc-50">Not sure which style suits you?</h2>
              <p className="text-sm text-zinc-400">Upload your photo, answer a few questions, and see your top matches side by side.</p>
            </div>
          </div>
          <Link
            to="/styles/find"
            className="px-6 py-3.5 rounded-2xl gradient-primary font-bold inline-flex items-center gap-2 hover:brightness-110 transition whitespace-nowrap"
          >
            Upload photo — find my style <HiOutlineArrowRight className="w-5 h-5" />
          </Link>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
