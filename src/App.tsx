import { useEffect, useState } from 'react';
import { onAuthStateChanged, signOut, User } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SplashScreen } from './components/SplashScreen';
import { WalletScreen } from './components/WalletScreen';
import { WelcomeScreen } from './components/WelcomeScreen';
import { WheelScreen } from './components/WheelScreen';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { ensureUserWalletOnSignIn, fetchUserWallet } from './services/walletService';
import { UserWallet } from './types';

const SPLASH_DURATION_MS = 2000;
const SPLASH_FADE_MS = 500;

function SpinFilsApp() {
  const [splashTimerDone, setSplashTimerDone] = useState(false);
  const [splashVisible, setSplashVisible] = useState(true);
  const [authReady, setAuthReady] = useState(false);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [wallet, setWallet] = useState<UserWallet | null>(null);
  const [pendingPhoneUser, setPendingPhoneUser] = useState<User | null>(null);
  const [activeView, setActiveView] = useState<'wheel' | 'wallet'>('wheel');
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  // 1. Strict 2-second Splash Screen timer
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSplashTimerDone(true);
    }, SPLASH_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, []);

  // Trigger fade-out once both 2 seconds and auth check are complete
  const shouldFadeOut = splashTimerDone && authReady;
  useEffect(() => {
    if (!shouldFadeOut) return;
    const fadeTimer = window.setTimeout(() => {
      setSplashVisible(false);
    }, SPLASH_FADE_MS);
    return () => window.clearTimeout(fadeTimer);
  }, [shouldFadeOut]);

  // 2. Firebase Auth state listener & one-time wallet resolution
  useEffect(() => {
    let active = true;

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!active) return;

      if (!user) {
        setCurrentUser(null);
        setWallet(null);
        setPendingPhoneUser(null);
        setAuthReady(true);
        return;
      }

      setCurrentUser(user);

      try {
        const existingWallet = await fetchUserWallet(user.uid);
        if (!active) return;

        if (existingWallet) {
          setWallet(existingWallet);
          setPendingPhoneUser(null);
          setShowAuthModal(false);
          setAuthNotice(null);
        } else {
          const isPhoneUser = Boolean(
            user.phoneNumber &&
              user.providerData.some((p) => p.providerId === 'phone')
          );

          if (isPhoneUser) {
            // New phone user needs to enter their display name once
            setPendingPhoneUser(user);
            setWallet(null);
            setShowAuthModal(true);
          } else {
            // Google user: create wallet once with 2 free demo spins
            const created = await ensureUserWalletOnSignIn(user, 'google');
            if (active) {
              setWallet(created);
              setPendingPhoneUser(null);
              setShowAuthModal(false);
              setAuthNotice(null);
            }
          }
        }
      } catch (error) {
        console.error('Auth wallet initialization error:', error);
      } finally {
        if (active) {
          setAuthReady(true);
        }
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // 3. Live wallet sync when authenticated and wallet exists
  const walletUid = wallet?.uid ?? null;
  useEffect(() => {
    if (!authReady || !currentUser || !walletUid) return;

    const path = `users/${walletUid}`;
    const unsubscribe = onSnapshot(
      doc(db, 'users', walletUid),
      (snapshot) => {
        if (snapshot.exists()) {
          setWallet(snapshot.data() as UserWallet);
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, path);
      }
    );

    return unsubscribe;
  }, [authReady, currentUser, walletUid]);

  const handleSignOut = async () => {
    await signOut(auth);
    setWallet(null);
    setPendingPhoneUser(null);
    setActiveView('wheel');
    setShowAuthModal(false);
  };

  const handleRequestAuth = (notice?: string) => {
    setAuthNotice(notice ?? null);
    setShowAuthModal(true);
  };

  return (
    <>
      {authReady && (
        activeView === 'wallet' && currentUser && wallet ? (
          <WalletScreen
            wallet={wallet}
            onSignOut={handleSignOut}
            onOpenWheel={() => setActiveView('wheel')}
          />
        ) : (
          <WheelScreen
            wallet={wallet}
            onOpenWallet={() => setActiveView('wallet')}
            onRequestAuth={handleRequestAuth}
            onSignOut={handleSignOut}
            onWalletUpdated={(updated) => setWallet(updated)}
          />
        )
      )}

      {/* Login Modal (Google / Phone Auth) opened from header or unauthenticated payment click */}
      {authReady && (showAuthModal || Boolean(pendingPhoneUser)) && !wallet && (
        <div
          className="fixed inset-0 z-50 bg-[#070E24]/60 flex items-end sm:items-center justify-center p-0 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Connexion Spin Fils"
        >
          <div className="w-full sm:max-w-[440px]">
            <WelcomeScreen
              isModal
              noticeMessage={authNotice}
              onClose={() => {
                setShowAuthModal(false);
                setAuthNotice(null);
              }}
              onAuthenticated={(loadedWallet) => {
                setWallet(loadedWallet);
                setShowAuthModal(false);
                setAuthNotice(null);
                setActiveView('wheel');
              }}
              pendingPhoneUser={pendingPhoneUser}
              onClearPendingPhoneUser={() => setPendingPhoneUser(null)}
            />
          </div>
        </div>
      )}

      {splashVisible && <SplashScreen fadingOut={shouldFadeOut} />}
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <SpinFilsApp />
    </ErrorBoundary>
  );
}
