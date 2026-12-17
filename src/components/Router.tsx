import { useState, useEffect } from 'react';
import { Dashboard } from '../pages/Dashboard';
import { Projects } from '../pages/Projects';
import { ProjectDetailBeta } from '../pages/ProjectDetailBeta';
import { Authorize } from '../pages/Authorize';
import { Settings } from '../pages/Settings';
import { Expenses } from '../pages/Expenses';
import { ResetPassword } from '../pages/ResetPassword';

export function Router() {
  const [currentPath, setCurrentPath] = useState(() => window.location.hash.slice(1) || '/dashboard');

  useEffect(() => {
    const path = window.location.hash.replace('#', '') || '/dashboard';
    setCurrentPath(path);

    const handleHashChange = () => {
      const newPath = window.location.hash.replace('#', '') || '/dashboard';
      setCurrentPath(newPath);
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const navigate = (path: string) => {
    window.location.hash = path;
    setCurrentPath(path);
  };

  const renderCurrentPage = () => {
    if (currentPath.startsWith('/authorize?')) return <Authorize key={currentPath} path={currentPath} />;
    if (currentPath.startsWith('/projects/')) {
      const projectId = currentPath.split('/')[2];
      if (projectId) {
        return (
          <ProjectDetailBeta
            projectId={projectId}
            onBack={() => navigate('/projects')}
          />
        );
      }
    }

    switch (currentPath) {
      case '/dashboard':
        return <Dashboard />;
      case '/projects':
        return <Projects />;
      case '/expenses':
        return <Expenses />;
      case '/settings':
        return <Settings />;
      case '/settings/complementos':
        return <Settings plugins />;
      case '/settings/integrations':
        return <Settings integrations />;
      case '/reset-password':
        return <ResetPassword />;
      default:
        return <Dashboard />;
    }
  };

  return (
    <>
      {renderCurrentPage()}
    </>
  );
}
