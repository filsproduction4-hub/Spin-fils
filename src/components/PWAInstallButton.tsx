import { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  // Never show when already installed in standalone mode
  if (isInstalled) {
    return null;
  }

  // Android / Chrome / Chromium native install prompt
  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="w-full min-h-[50px] px-6 rounded-full bg-[#FACC15] text-[#070E24] font-display text-[15px] font-bold flex items-center justify-center gap-2.5 hover:bg-[#EAB308] active:scale-[0.99] transition-all cursor-pointer"
      >
        <Download className="w-[18px] h-[18px]" aria-hidden="true" />
        <span>Installer l&apos;application</span>
      </button>
    );
  }

  // iPhone / Safari guided instructions
  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="w-full min-h-[50px] px-6 rounded-full bg-[#FACC15] text-[#070E24] font-display text-[15px] font-bold flex items-center justify-center gap-2.5 hover:bg-[#EAB308] active:scale-[0.99] transition-all cursor-pointer"
        >
          <Download className="w-[18px] h-[18px]" aria-hidden="true" />
          <span>Installer l&apos;application</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 bg-[#070E24]/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-6"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
          >
            <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-6 sm:p-8 border border-slate-200">
              <div className="flex items-center justify-between mb-4">
                <h2
                  id="ios-install-title"
                  className="font-display text-lg font-bold text-[#070E24]"
                >
                  Installer Spin Fils
                </h2>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-[#070E24] cursor-pointer"
                  aria-label="Fermer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-3 text-sm text-slate-700 leading-relaxed mb-6">
                <p className="flex items-center gap-2">
                  <span>1. Appuie sur le bouton</span>
                  <span className="inline-flex items-center gap-1 font-semibold text-[#070E24]">
                    <Share className="w-4 h-4" aria-hidden="true" />
                    Partager
                  </span>
                  <span>dans Safari.</span>
                </p>
                <p>
                  2. Fais défiler puis appuie sur{' '}
                  <strong className="text-[#070E24]">« Sur l&apos;écran d&apos;accueil »</strong>.
                </p>
                <p>
                  3. Appuie sur <strong className="text-[#070E24]">Ajouter</strong> en haut à droite.
                </p>
              </div>

              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full min-h-[48px] rounded-full bg-[#070E24] text-white text-sm font-semibold hover:bg-[#0E1A3D] transition-colors cursor-pointer"
              >
                Compris
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
