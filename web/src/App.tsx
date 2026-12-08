import { Navigate, NavLink, Outlet, Route, Routes } from "react-router-dom"
import type { Role } from "./api"
import { useAuth } from "./auth"
import { Loading } from "./ui"
import Login from "./pages/Login"
import Overview from "./pages/Overview"
import Users from "./pages/Users"
import Students from "./pages/Students"
import Audit from "./pages/Audit"
import Questions from "./pages/Questions"
import Import from "./pages/Import"
import Exams from "./pages/Exams"
import ExamDetail from "./pages/ExamDetail"
import AttemptDetail from "./pages/AttemptDetail"
import MyExams from "./pages/MyExams"
import SystemCheck from "./pages/SystemCheck"
import LiveProctor from "./pages/LiveProctor"
import TakeExam from "./pages/TakeExam"
import MyResults from "./pages/MyResults"
import Grading, { GradeExam } from "./pages/Grading"
import Incidents from "./pages/Incidents"
import Evidence from "./pages/Evidence"

/** Navigation per role, in the order each person works. The first entry is their home page. */
const NAV: { to: string; label: string; roles: Role[] }[] = [
  { to: "/my-exams", label: "My exams", roles: ["STUDENT"] },
  { to: "/my-results", label: "My results", roles: ["STUDENT"] },
  { to: "/overview", label: "Overview", roles: ["ADMIN", "FACULTY", "INVIGILATOR"] },
  { to: "/exams", label: "Exams", roles: ["ADMIN", "FACULTY"] },
  { to: "/questions", label: "Question bank", roles: ["ADMIN", "FACULTY"] },
  { to: "/grading", label: "Marking", roles: ["EVALUATOR", "ADMIN"] },
  { to: "/incidents", label: "Incidents", roles: ["INVIGILATOR", "ADMIN"] },
  { to: "/evidence", label: "Gadget evidence", roles: ["INVIGILATOR", "ADMIN"] },
  { to: "/students", label: "Students", roles: ["ADMIN"] },
  { to: "/users", label: "Staff accounts", roles: ["ADMIN"] },
  { to: "/audit", label: "Audit log", roles: ["ADMIN"] },
]

function Shell() {
  const { user, logout } = useAuth()
  const links = NAV.filter((n) => n.roles.some((r) => user!.roles.includes(r)))
  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">Secure Exams</div>
        {links.map((l) => (
          <NavLink key={l.to} to={l.to} className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}>
            {l.label}
          </NavLink>
        ))}
        <div className="sidebar-footer">
          <div>
            <div>{user!.name}</div>
            <div className="small">{user!.roles.map((r) => r.toLowerCase()).join(", ")}</div>
          </div>
          <button className="btn btn-sm" onClick={logout}>Sign out</button>
        </div>
      </nav>
      <main className="main">
        <Outlet />
      </main>
    </div>
  )
}

function RequireRole({ roles, children }: { roles: Role[]; children: React.ReactNode }) {
  const { has } = useAuth()
  return has(...roles) ? <>{children}</> : <Navigate to="/" replace />
}

function Home() {
  const { user } = useAuth()
  const first = NAV.find((n) => n.roles.some((r) => user!.roles.includes(r)))
  return <Navigate to={first?.to ?? "/login"} replace />
}

export default function App() {
  const { user, loading } = useAuth()
  if (loading) return <Loading />
  if (!user) {
    return (
      <Routes>
        <Route path="*" element={<Login />} />
      </Routes>
    )
  }
  const staff: Role[] = ["FACULTY", "ADMIN"]
  const watchers: Role[] = ["FACULTY", "ADMIN", "INVIGILATOR"]
  const guard = (roles: Role[], el: React.ReactNode) => <RequireRole roles={roles}>{el}</RequireRole>
  return (
    <Routes>
      {/* The exam screen is full-width, without the sidebar. */}
      <Route path="/attempt/:id" element={guard(["STUDENT"], <TakeExam />)} />
      <Route element={<Shell />}>
        <Route index element={<Home />} />
        <Route path="/my-exams" element={guard(["STUDENT"], <MyExams />)} />
        <Route path="/my-exams/:examId/start" element={guard(["STUDENT"], <SystemCheck />)} />
        <Route path="/my-results" element={guard(["STUDENT"], <MyResults />)} />
        <Route path="/overview" element={guard(watchers, <Overview />)} />
        <Route path="/exams" element={guard(staff, <Exams />)} />
        <Route path="/exams/:id" element={guard(watchers, <ExamDetail />)} />
        <Route path="/attempts/:id" element={guard(watchers, <AttemptDetail />)} />
        <Route path="/exams/:id/proctor" element={guard(["ADMIN", "INVIGILATOR"], <LiveProctor />)} />
        <Route path="/questions" element={guard(staff, <Questions />)} />
        <Route path="/questions/import" element={guard(staff, <Import />)} />
        <Route path="/grading" element={guard(["EVALUATOR", "ADMIN"], <Grading />)} />
        <Route path="/grading/:examId" element={guard(["EVALUATOR", "ADMIN"], <GradeExam />)} />
        <Route path="/incidents" element={guard(["INVIGILATOR", "ADMIN"], <Incidents />)} />
        <Route path="/evidence" element={guard(["INVIGILATOR", "ADMIN"], <Evidence />)} />
        <Route path="/students" element={guard(["ADMIN"], <Students />)} />
        <Route path="/users" element={guard(["ADMIN"], <Users />)} />
        <Route path="/audit" element={guard(["ADMIN"], <Audit />)} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}
