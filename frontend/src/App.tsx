import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { MainLayout } from './layouts/MainLayout';
import { LoginPage } from './pages/LoginPage';
import { LiveSlidePage } from './pages/LiveSlidePage';
import { PatientHomePage } from './pages/PatientHomePage';
import { RegisterPage } from './pages/RegisterPage';
import { StaffConsolePage } from './pages/StaffConsolePage';

export function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <MainLayout>
          <Routes>
            <Route path="/" element={<PatientHomePage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/staff" element={<StaffConsolePage />} />
            <Route path="/admin/chaos-lab" element={<StaffConsolePage initialTab="chaos-lab" />} />
            <Route path="/live-slide" element={<LiveSlidePage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </MainLayout>
      </BrowserRouter>
    </AuthProvider>
  );
}

export default App;
