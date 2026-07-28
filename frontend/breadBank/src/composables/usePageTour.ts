import { ref } from 'vue';
import { auth } from 'src/services/auth';

/**
 * First-visit guided walkthrough for a page. Mirrors the dashboard's demo tour:
 * for the showcase (demo) account it auto-launches the very first time the page
 * is opened — remembered per page in localStorage so it never nags on repeat
 * visits — while everyone can replay it via the returned `startTour`.
 *
 * Usage:
 *   const { tourActive, startTour, maybeAutoStart } = usePageTour('budgets');
 *   // bind <TourGuide v-model="tourActive" :steps="steps" /> and a replay button,
 *   // then call maybeAutoStart() once the page's data has loaded (so the
 *   // spotlight targets exist in the DOM).
 *
 * @param key stable per-page id used for the localStorage "seen" flag.
 */
export function usePageTour(key: string) {
  const tourActive = ref(false);
  const startTour = () => { tourActive.value = true; };

  const seenKey = `bb_tour_seen_${key}`;

  const maybeAutoStart = () => {
    if (!auth.isDemo()) return;
    if (localStorage.getItem(seenKey)) return;
    localStorage.setItem(seenKey, '1');
    // Let the freshly-loaded data paint before the tour measures its targets.
    setTimeout(startTour, 350);
  };

  return { tourActive, startTour, maybeAutoStart };
}
