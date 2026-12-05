import { useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import SupplierPortal from './pages/supplier/SupplierPortal';
import SupplierLogin from './pages/SupplierLogin';
import { supabase } from './lib/supabase';
import { fetchSupplierAccount } from './lib/supplierAuth';

/*
 * Portal do Fornecedor da FORNEXA, servido pelo Forboox em /fornecedor.
 * Mesmas rotas de lá: /fornecedor e /fornecedor/login. A guarda é a mesma do
 * App.tsx da FORNEXA: exige sessão E cadastro de fornecedor.
 */

function SessionLoading({ label }: { label: string }) {
  return (
    <div className="min-h-screen bg-gray-50 dark:bg-navy-900 flex items-center justify-center">
      <div className="text-center">
        <div className="w-10 h-10 border-4 border-gray-200 border-t-black dark:border-navy-700 dark:border-t-white rounded-full animate-spin mx-auto" />
        <p className="text-sm text-gray-500 dark:text-slate-400 mt-4">{label}</p>
      </div>
    </div>
  );
}

function SupplierRoute({ children }: { children: ReactNode }) {
  const [checking, setChecking] = useState(true);
  const [isSupplier, setIsSupplier] = useState(false);

  useEffect(() => {
    let mounted = true;
    const check = async () => {
      const { data, error } = await supabase.auth.getSession();
      if (!mounted) return;
      if (error || !data.session?.user) {
        localStorage.removeItem('fornexa_supplier');
        setIsSupplier(false);
        setChecking(false);
        return;
      }
      const supplier = await fetchSupplierAccount(data.session.user.id);
      if (!mounted) return;
      if (!supplier) localStorage.removeItem('fornexa_supplier');
      setIsSupplier(Boolean(supplier));
      setChecking(false);
    };
    check();
    return () => {
      mounted = false;
    };
  }, []);

  if (checking) return <SessionLoading label="Verificando acesso do fornecedor..." />;
  if (!isSupplier) return <Navigate to="/fornecedor/login" replace />;
  return <>{children}</>;
}

export default function App() {
  useEffect(() => {
    document.documentElement.classList.add('dark');
  }, []);

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/fornecedor/login" element={<SupplierLogin />} />
        <Route
          path="/fornecedor"
          element={
            <SupplierRoute>
              <SupplierPortal />
            </SupplierRoute>
          }
        />
        <Route path="*" element={<Navigate to="/fornecedor" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
