// تسجيل الـservice worker في الإنتاج فقط؛ التحديث يصل مع التنقّل التالي دون إعادة تحميل قسرية
// تقاطع العدّ، وطابور القراءات المحلي لا يُمس. Registers the service worker in production only;
// updates arrive on the next navigation without a forced reload interrupting counting, and the
// local readings queue is never touched.
export const registerServiceWorker = (): void => {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // فشل التسجيل لا يعطّل التطبيق؛ يعمل كويب عادي. A failed registration never breaks the app.
    });
  });
};

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

// هل يعمل التطبيق مثبّتًا أصلًا؟ Is the app already running installed?
export const isStandalone = (): boolean =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as { standalone?: boolean }).standalone === true;

// آيفون/آيباد لا يطلق beforeinstallprompt فيحتاج إرشادًا يدويًا.
// iPhone/iPad never fire beforeinstallprompt, so they need manual guidance.
export const isIos = (): boolean =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
