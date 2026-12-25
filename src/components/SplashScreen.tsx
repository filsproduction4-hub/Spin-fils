import { SpinFilsLogo } from './SpinFilsLogo';

interface SplashScreenProps {
  fadingOut?: boolean;
}

export function SplashScreen({ fadingOut = false }: SplashScreenProps) {
  return (
    <div
      className={`fixed inset-0 z-50 h-[100dvh] w-full bg-[#070E24] text-white overflow-hidden select-none transition-opacity duration-500 ease-out ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
      aria-hidden={fadingOut}
    >
      {/* Exact screen center: large gently spinning wheel + Spin Fils */}
      <div className="absolute inset-0 flex flex-col items-center justify-center px-6">
        <div className="flex flex-col items-center gap-5">
          <SpinFilsLogo size={116} variant="dark" animateSplash={true} />
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white">
            Spin Fils
          </h1>
        </div>
      </div>

      {/* Bottom centered small white credit */}
      <p className="absolute bottom-8 sm:bottom-10 left-0 right-0 text-center text-xs sm:text-sm font-normal tracking-wide text-white">
        par Filsproduction
      </p>
    </div>
  );
}
