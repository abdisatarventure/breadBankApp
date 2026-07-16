import { defineRouter } from '#q-app/wrappers';
import {
  createMemoryHistory,
  createRouter,
  createWebHashHistory,
  createWebHistory,
} from 'vue-router';
import routes from './routes';
import { auth } from 'src/services/auth';

/*
 * If not building with SSR mode, you can
 * directly export the Router instantiation;
 *
 * The function below can be async too; either use
 * async/await or return a Promise which resolves
 * with the Router instance.
 */

export default defineRouter(function (/* { store, ssrContext } */) {
  const createHistory = process.env.SERVER
    ? createMemoryHistory
    : process.env.VUE_ROUTER_MODE === 'history'
      ? createWebHistory
      : createWebHashHistory;

  const Router = createRouter({
    scrollBehavior: () => ({ left: 0, top: 0 }),
    routes,

    // Leave this as is and make changes in quasar.conf.js instead!
    // quasar.conf.js -> build -> vueRouterMode
    // quasar.conf.js -> build -> publicPath
    history: createHistory(process.env.VUE_ROUTER_BASE),
  });

  Router.beforeEach((to, _from, next) => {
    const isAuth = auth.isAuthenticated();

    if (to.path.startsWith('/app') && !isAuth) {
      // Clear any expired-token remnants so the login page starts clean.
      auth.logout();
      return next('/login');
    }

    if ((to.path === '/login' || to.path === '/register') && isAuth) {
      return next('/app/dashboard');
    }

    return next();
  });

  // A deploy renames the hashed chunks; a stale page then fails to lazy-load
  // routes ("error loading dynamically imported module"). One forced reload
  // fetches the fresh index. The flag prevents a reload loop if it persists.
  Router.onError((err) => {
    const msg = String(err?.message ?? err);
    if (/dynamically imported module|Failed to fetch dynamically|Unable to preload CSS/i.test(msg)) {
      if (sessionStorage.getItem('bb_chunk_reload') !== '1') {
        sessionStorage.setItem('bb_chunk_reload', '1');
        window.location.reload();
      }
    } else {
      sessionStorage.removeItem('bb_chunk_reload');
    }
  });

  return Router;
});
