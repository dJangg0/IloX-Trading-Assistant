import './landing.css';
import { Nav } from './Nav';
import { Hero } from './Hero';
import { Features } from './Features';
import { Strategies } from './Strategies';
import { Pricing } from './Pricing';
import { Faq } from './Faq';
import { Footer } from './Footer';

/** Signed-out marketing page, styled like a prop-firm site. Sections link via #ids from the nav. */
export function Landing() {
  return (
    <div className="lp">
      <Nav />
      <main>
        <Hero />
        <Features />
        <Strategies />
        <Pricing />
        <Faq />
      </main>
      <Footer />
    </div>
  );
}
