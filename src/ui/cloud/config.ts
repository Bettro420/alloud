// Alload's Firebase project (web app config). These values are public by design: they identify the project, they are
// not secrets. Access to data is controlled by the security rules in firebase/firestore.rules.
// null = accounts are not set up yet; the app then shows that, and everything else works without an account.
export const FIREBASE_CONFIG: { apiKey: string; authDomain: string; projectId: string; appId: string; storageBucket?: string; messagingSenderId?: string } | null = null;

export const PRIVACY_URL = 'https://alloud-site.vercel.app/privacy.html';
