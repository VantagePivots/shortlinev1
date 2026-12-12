import { useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Outlet, Route, Routes } from 'react-router-dom';
import { AppListPage } from './apps/AppListPage';
import { AcceptInvitePage } from './auth/AcceptInvitePage';
import { useAuth } from './auth/AuthProvider';
import { SignInPage } from './auth/SignInPage';
import { SignUpPage } from './auth/SignUpPage';
import { VerifyPage } from './auth/VerifyPage';
import { ForgotPage } from './auth/ForgotPage';
import { ResetPage } from './auth/ResetPage';
import { AppPage } from './apps/AppPage';
import { AppRail } from './apps/AppRail';
import { BuildPage } from './apps/BuildPage';
import { AutomationDesigner } from './automations/AutomationDesigner';
import { RunLogPage } from './automations/RunLogPage';
import { HomeChooser } from './apps/HomeChooser';
import { FormEditor } from './forms/FormEditor';
import { FormPage } from './forms/FormPage';
import { askBeforeLeaving } from './forms/useLeaveGuard';
import { ImportCheck } from './import/ImportCheck';
import { ImportDone } from './import/ImportDone';
import { ImportPage } from './import/ImportPage';
import { ImportStart } from './import/ImportStart';
import { NewAppPage } from './apps/NewAppPage';
import { ReportDesigner } from './reports/ReportDesigner';
import { ReportPage } from './reports/ReportPage';
import { PrintView, TablePrintView } from './reports/PrintView';
import { PeoplePage } from './roles/PeoplePage';
import { RoleEditor } from './roles/RoleEditor';
import { RolesPage } from './roles/RolesPage';
import { SeeAsBanner } from './roles/SeeAsBanner';
import { RecordPage } from './tables/RecordPage';
import { TablePage } from './tables/TablePage';
import { AccountLine } from './account/AccountLine';
import { AccountPage } from './account/AccountPage';
import { MARK_BOX, MARK_PATH } from './site/brand';
import { useDesk } from './useDesk';

function Header() {
  const { me, signOut } = useAuth();
  const [failed, setFailed] = useState(false);
  async function leave() {
    setFailed(false);
    try {
      await signOut();
    } catch {
      setFailed(true);
    }
  }
  return (
    <>
    <header className="topbar">
      <Link to="/apps" className="brand">
        <span className="brand-line">
          <svg className="mark" viewBox={MARK_BOX} width="32" height="24" aria-hidden="true" focusable="false"><path fillRule="evenodd" d={MARK_PATH} /></svg>
          <span className="wordmark">Tabulary</span>
        </span>
      </Link>
      {me ? (
        <div className="who">
          <span className="account">{me.accountName}</span>
          <NavLink to="/account">Account</NavLink>
          {/* A page with something typed asks first, as it does before any other leave. */}
          <button type="button" onClick={() => askBeforeLeaving(() => void leave())}>Sign out</button>
        </div>
      ) : null}
    </header>
    {failed ? <p role="alert" className="form-alert banner">Couldn't sign out. Check your connection and try again.</p> : null}
    </>
  );
}

function Layout() {
  const { me } = useAuth();
  // At desk width the pages of an app have a rail beside them; below it, nothing is added.
  const desk = useDesk();
  return (
    <>
      <Header />
      <AccountLine />
      <SeeAsBanner />
      {desk && me ? <AppRail /> : null}
      <main><Outlet /></main>
    </>
  );
}

/** Sends anyone not signed in to the sign-in screen. The server still decides what a signed-in person may see. */
function RequireSignIn({ children }: { children: ReactNode }) {
  const { me, loading, loadError, retry } = useAuth();
  if (loading) return <p role="status" className="page">Loading...</p>;
  if (loadError) {
    return (
      <section className="page">
        <p role="alert" className="form-alert">{loadError}</p>
        <button type="button" onClick={retry}>Try again</button>
      </section>
    );
  }
  if (!me) return <Navigate to="/signin" replace />;
  return children;
}

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/signup" element={<SignUpPage />} />
        <Route path="/verify" element={<VerifyPage />} />
        <Route path="/signin" element={<SignInPage />} />
        <Route path="/accept-invite" element={<AcceptInvitePage />} />
        <Route path="/forgot" element={<ForgotPage />} />
        <Route path="/reset" element={<ResetPage />} />
        <Route path="/account" element={<RequireSignIn><AccountPage /></RequireSignIn>} />
        <Route path="/apps" element={<RequireSignIn><AppListPage /></RequireSignIn>} />
        <Route path="/" element={<RequireSignIn><Navigate to="/apps" replace /></RequireSignIn>} />
        <Route path="/apps/:appId" element={<RequireSignIn><AppPage /></RequireSignIn>} />
        <Route path="/apps/:appId/build" element={<RequireSignIn><BuildPage /></RequireSignIn>} />
        <Route path="/apps/:appId/automations/new" element={<RequireSignIn><AutomationDesigner /></RequireSignIn>} />
        <Route path="/automations/:automationId/edit" element={<RequireSignIn><AutomationDesigner /></RequireSignIn>} />
        <Route path="/apps/:appId/automations/runs" element={<RequireSignIn><RunLogPage /></RequireSignIn>} />
        <Route path="/apps/:appId/home" element={<RequireSignIn><HomeChooser /></RequireSignIn>} />
        <Route path="/apps/:appId/roles" element={<RequireSignIn><RolesPage /></RequireSignIn>} />
        <Route path="/apps/:appId/roles/new" element={<RequireSignIn><RoleEditor /></RequireSignIn>} />
        <Route path="/roles/:roleId/edit" element={<RequireSignIn><RoleEditor /></RequireSignIn>} />
        <Route path="/apps/:appId/people" element={<RequireSignIn><PeoplePage /></RequireSignIn>} />
        <Route path="/tables/:tableId" element={<RequireSignIn><TablePage /></RequireSignIn>} />
        <Route path="/tables/:tableId/records/new" element={<RequireSignIn><RecordPage /></RequireSignIn>} />
        <Route path="/tables/:tableId/records/:id" element={<RequireSignIn><RecordPage /></RequireSignIn>} />
        <Route path="/tables/:tableId/forms/new" element={<RequireSignIn><FormEditor /></RequireSignIn>} />
        <Route path="/forms/:formId/edit" element={<RequireSignIn><FormEditor /></RequireSignIn>} />
        <Route path="/forms/:formId" element={<RequireSignIn><FormPage /></RequireSignIn>} />
        <Route path="/forms/:formId/records/:recordId" element={<RequireSignIn><FormPage /></RequireSignIn>} />
        <Route path="/tables/:tableId/reports/new" element={<RequireSignIn><ReportDesigner /></RequireSignIn>} />
        <Route path="/reports/:reportId/edit" element={<RequireSignIn><ReportDesigner /></RequireSignIn>} />
        <Route path="/reports/:reportId/print" element={<RequireSignIn><PrintView /></RequireSignIn>} />
        <Route path="/tables/:tableId/print" element={<RequireSignIn><TablePrintView /></RequireSignIn>} />
        <Route path="/reports/:reportId" element={<RequireSignIn><ReportPage /></RequireSignIn>} />
        <Route path="/tables/:tableId/import" element={<RequireSignIn><ImportStart /></RequireSignIn>} />
        <Route path="/apps/:appId/import" element={<RequireSignIn><ImportStart /></RequireSignIn>} />
        <Route path="/imports/:importId" element={<RequireSignIn><ImportPage /></RequireSignIn>} />
        <Route path="/imports/:importId/check" element={<RequireSignIn><ImportCheck /></RequireSignIn>} />
        <Route path="/imports/:importId/done" element={<RequireSignIn><ImportDone /></RequireSignIn>} />
        <Route path="/apps/new" element={<RequireSignIn><NewAppPage /></RequireSignIn>} />
        <Route path="*" element={<RequireSignIn><Navigate to="/apps" replace /></RequireSignIn>} />
      </Route>
    </Routes>
  );
}
