import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getDatabase,
  ref,
  get,
  set,
  update,
  remove,
  push,
  onValue,
  onDisconnect,
  runTransaction,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';
import { firebaseConfig, TEACHER_EMAIL, isFirebaseConfigured } from './firebase-config.js';

export const firebaseReady = isFirebaseConfigured();

export const app = firebaseReady ? initializeApp(firebaseConfig) : null;
export const auth = firebaseReady ? getAuth(app) : null;
export const db = firebaseReady ? getDatabase(app) : null;

export function isTeacherUser(user) {
  if (!user || user.isAnonymous || !user.email) return false;
  if (TEACHER_EMAIL && !TEACHER_EMAIL.includes('REPLACE_WITH_')) {
    return user.email.trim().toLowerCase() === TEACHER_EMAIL.trim().toLowerCase();
  }
  return true;
}

export function ensureAnonymousAuth() {
  if (!auth) return Promise.reject(new Error('尚未完成 firebase-config.js 設定'));
  return new Promise((resolve, reject) => {
    const unsub = onAuthStateChanged(auth, async user => {
      unsub();
      if (user) {
        resolve(user);
        return;
      }
      try {
        const cred = await signInAnonymously(auth);
        resolve(cred.user);
      } catch (err) {
        reject(err);
      }
    }, reject);
  });
}

export {
  TEACHER_EMAIL,
  ref,
  get,
  set,
  update,
  remove,
  push,
  onValue,
  onDisconnect,
  runTransaction,
  serverTimestamp,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
};
