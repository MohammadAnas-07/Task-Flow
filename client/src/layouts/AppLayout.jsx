import { Suspense } from 'react';
import { Outlet } from 'react-router-dom';
import PageFallback from '../components/PageFallback';
import Sidebar from '../components/Sidebar';
import Navbar from '../components/Navbar';
import GlobalSearchModal from '../components/GlobalSearchModal';
import FloatingActionMenu from '../components/FloatingActionMenu';

export default function AppLayout() {
  return (
    <div className="flex h-screen bg-theme-bg text-theme-text font-sans overflow-hidden">
      <Sidebar />
      <div className="flex flex-col flex-1 min-w-0 overflow-hidden relative">
        <Navbar />
        <main className="flex-1 overflow-y-auto p-4 lg:p-8 pt-[80px]">
          <div className="max-w-7xl mx-auto w-full">
            {/* Inner boundary: sidebar and navbar stay while a lazy page loads. */}
            <Suspense fallback={<PageFallback />}>
              <Outlet />
            </Suspense>
          </div>
        </main>
        <GlobalSearchModal />
        <FloatingActionMenu />
      </div>
    </div>
  );
}
