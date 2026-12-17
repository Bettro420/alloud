// Alload's Firebase project (web app config). These values are public by design: they identify the project, they are
// not secrets. Access to data is controlled by the security rules in firebase/firestore.rules.
// null = accounts are not set up yet; the app then shows that, and everything else works without an account.
export const FIREBASE_CONFIG: { apiKey: string; authDomain: string; projectId: string; appId: string; storageBucket?: string; messagingSenderId?: string } | null = {
  apiKey: 'AIzaSyBuicPNvprSzQ3tqoyi7wTnCVC5LrOASc0',
  authDomain: 'alload-b091e.firebaseapp.com',
  projectId: 'alload-b091e',
  storageBucket: 'alload-b091e.firebasestorage.app',
  messagingSenderId: '333210825034',
  appId: '1:333210825034:web:ba3bb32902d47b9e0851b3',
};

export const PRIVACY_URL = 'https://alloud-site.vercel.app/privacy.html';
