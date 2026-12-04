import { GoogleAuthProvider, signInWithPopup, onAuthStateChanged, onIdTokenChanged, User, deleteUser, reauthenticateWithPopup } from 'firebase/auth';
import { auth } from './firebase';
import { supabase } from './supabase';

// Realtime must use the same verified Firebase JWT as REST queries.
onIdTokenChanged(auth, user => {
  void (async () => {
    const token = user ? await user.getIdToken() : null;
    if (token) await supabase.realtime.setAuth(token);
    else await supabase.removeAllChannels();
  })().catch(error => console.warn('[Supabase realtime authentication]', error instanceof Error ? error.message : 'Authentication error'));
});

// Only tokens from explicit Sheets authorization belong in this cache.
const ACCESS_TOKEN_KEY = 'eu_gerencio_google_sheets_token';
const TOKEN_OWNER_KEY = 'eu_gerencio_google_token_owner';
const TOKEN_EXPIRY_KEY = 'eu_gerencio_google_token_expires';
let sheetsAuthorization:Promise<string|null>|null=null;
let cachedAccessToken: string | null = typeof window !== 'undefined' ? sessionStorage.getItem(ACCESS_TOKEN_KEY) : null;

export const initAuth = (
  onAuthSuccess?: (user: User, token?: string | null) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      if (!cachedAccessToken && typeof window !== 'undefined') {
        cachedAccessToken = sessionStorage.getItem(ACCESS_TOKEN_KEY);
      }
      if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
    } else {
      cachedAccessToken = null;
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem(ACCESS_TOKEN_KEY);
        sessionStorage.removeItem(TOKEN_EXPIRY_KEY);
      }
      if (onAuthFailure) onAuthFailure();
    }
  });
};

export const googleSignIn = async (): Promise<{ user: User }> => {
  const result = await signInWithPopup(auth, new GoogleAuthProvider());
  return { user: result.user };
};

/** Called directly from the export click so browsers allow the authorization popup. */
export const getAccessToken = (): Promise<string | null> => {
  if (!auth.currentUser) return Promise.resolve(null);
  const expiry=Number(sessionStorage.getItem(TOKEN_EXPIRY_KEY)||0);
  if(cachedAccessToken && expiry>Date.now() && sessionStorage.getItem(TOKEN_OWNER_KEY)===auth.currentUser.uid)return Promise.resolve(cachedAccessToken);
  if(sheetsAuthorization)return sheetsAuthorization;
  const exportProvider=new GoogleAuthProvider();
  exportProvider.addScope('https://www.googleapis.com/auth/drive.file');
  exportProvider.addScope('https://www.googleapis.com/auth/spreadsheets');
  exportProvider.setCustomParameters({prompt:'consent',login_hint:auth.currentUser.email||''});
  // Reauthentication prevents silently switching the active store to another Google account.
  sheetsAuthorization=reauthenticateWithPopup(auth.currentUser,exportProvider).then(result=>{
    const token=GoogleAuthProvider.credentialFromResult(result)?.accessToken;
    if(!token)throw new Error('GOOGLE_AUTH');
    cachedAccessToken=token;
    sessionStorage.setItem(ACCESS_TOKEN_KEY,token);
    sessionStorage.setItem(TOKEN_EXPIRY_KEY,String(Date.now()+50*60*1000));
    sessionStorage.setItem(TOKEN_OWNER_KEY,result.user.uid);
    return token;
  }).finally(()=>{sheetsAuthorization=null;});
  return sheetsAuthorization;
};

export function invalidateGoogleAccessToken(){
  cachedAccessToken=null;
  sessionStorage.removeItem(ACCESS_TOKEN_KEY);
  sessionStorage.removeItem(TOKEN_EXPIRY_KEY);
  sessionStorage.removeItem(TOKEN_OWNER_KEY);
}

export const logout = async () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('auth-user-changed'));
  await supabase.removeAllChannels();
  await auth.signOut();
  cachedAccessToken = null;
  sessionStorage.removeItem(TOKEN_EXPIRY_KEY);
  sessionStorage.removeItem(TOKEN_OWNER_KEY);
  if (typeof window !== 'undefined') {
    sessionStorage.removeItem(ACCESS_TOKEN_KEY);
  }
};

export async function cancelOnboardingAuth(user: User) {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.uid !== user.uid) throw new Error('The active account changed');

  try {
    await deleteUser(currentUser);
  } catch (error) {
    if (errorCode(error) !== 'auth/requires-recent-login') throw error;

    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ login_hint: currentUser.email ?? '', prompt: 'select_account' });
    const confirmed = await reauthenticateWithPopup(currentUser, provider).catch(error => {
      const code = errorCode(error);
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return null;
      throw error;
    });
    if (confirmed) {
      if (confirmed.user.uid !== user.uid || auth.currentUser?.uid !== user.uid) {
        throw new Error('The active account changed');
      }
      await deleteUser(currentUser);
    }
  }

  // Avoid signing out a different account if the session changed during confirmation.
  if (auth.currentUser && auth.currentUser.uid !== user.uid) throw new Error('The active account changed');
  await logout();
}

function errorCode(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

export const deleteUserAccountAuth = async () => {
  if (auth.currentUser) {
    try {
      await deleteUser(auth.currentUser);
    } catch (err: any) {
      if (err.code === 'auth/requires-recent-login') {
        console.warn('Re-auth required for auth deleteUser, falling back to signOut');
      } else {
        throw err;
      }
    }
  }
  await logout();
};
