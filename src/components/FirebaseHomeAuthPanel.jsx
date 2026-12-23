import { useNhisSelf } from "./useNhisSelf.js";
import { NHIS_EDI_PATH, nhisPreviewEnabled } from "../lib/nhisCheckups.js";
import { useEffect, useMemo, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { Link } from "react-router-dom";
import AdminNotificationPanel, { AdminNotificationBadge } from "./AdminNotificationPanel.jsx";
import FirebaseAccessRequestAction from "./FirebaseAccessRequestAction.jsx";
import FirebaseHomeroomAccessRequestAction from "./FirebaseHomeroomAccessRequestAction.jsx";
import FirebaseSignInActions from "./FirebaseSignInActions.jsx";
import { CURRENT_SCHOOL_YEAR, CURRENT_SEMESTER } from "../config/school.js";
import { auth } from "../lib/firebase.js";
import {
  getFriendlyAuthErrorMessage,
  getAuthProvider,
  getMicrosoftSchoolDomainBlockMessage,
  signInWithGoogle,
  signInWithMicrosoft,
  signOutFirebase,
} from "../lib/firebaseAuth.js";
import { getRoleLabels } from "../lib/firebaseRoles.js";
import { ensureTeamStaffAssignment } from "../lib/teamStaffAccess.js";
import { ensureUserProfile, getInternalDisplayName, getUserAssignmentResult, isAdmin, isHealthTeacher, isHomeroom, isStaff } from "../lib/userProfile.js";

const HOURLY_INSTRUCTOR_POSITIONS = new Set(["강사", "시간강사"]);

function normalizePosition(value) {
  return String(value || "").trim().replace(/\s+/g, " ");
}

function canOpenMySubmissionStatus(assignment) {
  return assignment?.active === true && !HOURLY_INSTRUCTOR_POSITIONS.has(normalizePosition(assignment.position));
}

function getPrimaryRoleLabel(assignment) {
  const position = normalizePosition(assignment?.position);
  if (position) return position;

  const labels = getRoleLabels(assignment?.roles);
  if (labels.includes("보건교사")) return "보건교사";
  if (labels.includes("담임교사")) return "담임교사";
  if (labels.includes("교직원")) return "교직원";
  return labels[0] || "권한 확인 필요";
}

function RoleSummary({ assignment }) {
  const labels = getRoleLabels(assignment?.roles);

  if (!assignment) return <span className="text-xs font-medium text-[#627083]">권한 확인 필요</span>;
  if (!labels.length) return <span className="text-xs font-medium text-[#627083]">역할 미등록</span>;

  return (
    <div className="flex flex-wrap gap-1.5">
      {labels.map((label) => (
        <span key={label} className="rounded-[8px] border border-[#DDEAE7] bg-white px-2 py-0.5 text-[11px] font-medium text-[#3154A3]">
          {label}
        </span>
      ))}
    </div>
  );
}

export default function FirebaseHomeAuthPanel({ className = "" }) {
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [assignmentResult, setAssignmentResult] = useState(null);
  const [status, setStatus] = useState("loading");
  const [isWorking, setIsWorking] = useState(false);
  const [message, setMessage] = useState("");

  const assignment = assignmentResult?.assignment || null;
  const displayName = getInternalDisplayName({ profile, user }) || "교직원";
  const roleLabel = getPrimaryRoleLabel(assignment);
  const canOpenDashboard = useMemo(() => assignment?.active === true && (isHealthTeacher(assignment) || isAdmin(assignment)), [assignment]);
  const nhis = useNhisSelf(nhisPreviewEnabled() ? user?.uid : null);
  const canOpenMyStatus = useMemo(() => canOpenMySubmissionStatus(assignment), [assignment]);
  const canRequestHomeroomAccess = useMemo(() => {
    return (
      assignment?.active === true &&
      isStaff(assignment) &&
      !isHomeroom(assignment) &&
      !isHealthTeacher(assignment) &&
      !isAdmin(assignment)
    );
  }, [assignment]);
  const needsInitialHomeroomConfirmation = useMemo(() => {
    return canRequestHomeroomAccess && getAuthProvider(user) === "microsoft" && assignment?.homeroomStatusConfirmed !== true;
  }, [assignment, canRequestHomeroomAccess, user]);
  const canShowHomeroomGuide = canRequestHomeroomAccess && assignment?.homeroomStatusChoice !== "not_homeroom_teacher";
  const isSignedIn = Boolean(user);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      setProfile(null);
      setAssignmentResult(null);
      setStatus(currentUser ? "loading" : "signed-out");
      if (currentUser) setMessage("");

      if (!currentUser) return;

      try {
        const blockedMessage = getMicrosoftSchoolDomainBlockMessage(currentUser);
        if (blockedMessage) {
          await signOutFirebase();
          setUser(null);
          setStatus("signed-out");
          setMessage(blockedMessage);
          return;
        }

        const ensuredProfile = await ensureUserProfile(currentUser);
        const teamStaffResult = await ensureTeamStaffAssignment(currentUser, ensuredProfile);
        if (teamStaffResult.ok === false) {
          setStatus("error");
          setMessage(teamStaffResult.message);
          return;
        }

        const nextAssignmentResult = await getUserAssignmentResult(currentUser.uid, CURRENT_SCHOOL_YEAR, CURRENT_SEMESTER);
        setProfile(ensuredProfile);
        setAssignmentResult(nextAssignmentResult);
        setStatus("signed-in");
      } catch (error) {
        console.error("[firebase-home] auth load failed", error);
        setStatus("error");
        setMessage("사용자 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.");
      }
    });

    return unsubscribe;
  }, []);

  const handleMicrosoftSignIn = async () => {
    setIsWorking(true);
    setMessage("");
    try {
      await signInWithMicrosoft();
    } catch (error) {
      console.error("[firebase-home] sign in failed", error);
      setMessage(getFriendlyAuthErrorMessage(error, "Microsoft Teams 로그인에 실패했습니다."));
    } finally {
      setIsWorking(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setIsWorking(true);
    setMessage("");
    try {
      await signInWithGoogle();
    } catch (error) {
      console.error("[firebase-home] google sign in failed", error);
      setMessage(getFriendlyAuthErrorMessage(error, "Google 계정으로 로그인하지 못했습니다."));
    } finally {
      setIsWorking(false);
    }
  };

  const handleSignOut = async () => {
    setIsWorking(true);
    setMessage("");
    try {
      await signOutFirebase();
    } catch (error) {
      console.error("[firebase-home] sign out failed", error);
      setMessage("로그아웃 중 문제가 발생했습니다.");
    } finally {
      setIsWorking(false);
    }
  };

  return (
    <div className={`rounded-[12px] border border-[#DDEAE7] ${isSignedIn ? "bg-[#FBFCFF]" : "bg-[#F8FAFA]"} p-2.5 text-[#102047] sm:p-3 ${className}`}>
      {!isSignedIn && (
        <>
          <p className="text-[11px] font-semibold text-[#0D4EA6]">교직원 로그인</p>
          <p className="mt-1 text-xs font-normal leading-5 text-[#627083]" style={{ wordBreak: "keep-all", overflowWrap: "anywhere" }}>
            교사는 학교 Teams 계정을, 그 외 교직원은 등록된 Google 계정을 사용할 수 있습니다.
          </p>
        </>
      )}

      {status === "loading" && (
        <p className="mt-3 rounded-[8px] border border-[#DDEAE7] bg-white px-3 py-2 text-xs font-semibold text-[#627083]">
          로그인 상태 확인 중
        </p>
      )}

      {status !== "loading" && !user && (
        <FirebaseSignInActions
          compact
          isWorking={isWorking}
          message={message}
          onGoogleSignIn={handleGoogleSignIn}
          onMicrosoftSignIn={handleMicrosoftSignIn}
        />
      )}

      {user && (
        <div className="space-y-2.5">
          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-[#102047]">{displayName} · {roleLabel}</p>
              <p className="mt-0.5 truncate text-xs font-normal leading-5 text-[#627083]">
                {CURRENT_SCHOOL_YEAR}학년도 {CURRENT_SEMESTER}학기
              </p>
            </div>
            <button
              type="button"
              onClick={handleSignOut}
              disabled={isWorking}
              className="min-h-8 self-start rounded-[8px] px-2 py-1 text-xs font-medium text-[#627083] transition hover:bg-white hover:text-[#102047] disabled:cursor-not-allowed disabled:opacity-50 sm:self-auto"
            >
              로그아웃
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[11px] font-medium text-[#627083]">현재 권한</p>
            <RoleSummary assignment={assignment} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              to="/firebase-submissions"
              className="inline-flex min-h-9 items-center justify-center rounded-[9px] bg-[#0D4EA6] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#183B8F]"
            >
              제출·신청·보고 센터
            </Link>
            {nhis?.data?.capabilities?.clerk === true && (
              <Link to={NHIS_EDI_PATH} className="inline-flex min-h-9 items-center rounded-[9px] border border-[#C8D8FF] bg-white px-3 text-xs font-semibold text-[#0D4EA6]">
                행정실 EDI 업무
              </Link>
            )}
            {canOpenMyStatus && (
              <Link
                to="/my-submission-status"
                className="inline-flex min-h-9 items-center justify-center rounded-[9px] border border-[#C8D8FF] bg-white px-3 py-1.5 text-xs font-semibold text-[#0D4EA6] transition hover:bg-[#FBFCFF]"
              >
                나의 제출·이수 현황
              </Link>
            )}
            {canOpenDashboard && (
              <Link
                to="/firebase-dashboard"
                className="inline-flex min-h-9 items-center justify-center rounded-[9px] border border-[#DDEAE7] bg-white px-3 py-1.5 text-xs font-semibold text-[#102047] transition hover:bg-[#FBFCFF]"
              >
                관리자 화면
                <AdminNotificationBadge user={user} enabled={canOpenDashboard} />
              </Link>
            )}
          </div>
          {canOpenDashboard && (
            <div className="border-t border-[#DDEAE7] pt-2.5">
              <AdminNotificationPanel user={user} enabled={canOpenDashboard} compact />
            </div>
          )}
          {canShowHomeroomGuide && (
            <FirebaseHomeroomAccessRequestAction
              user={user}
              profile={profile}
              assignment={assignment}
              initialChoiceRequired={needsInitialHomeroomConfirmation}
              onPromptConfirmed={(choice) => {
                setAssignmentResult((current) => current?.assignment ? ({
                  ...current,
                  assignment: {
                    ...current.assignment,
                    homeroomStatusConfirmed: true,
                    homeroomStatusChoice: choice,
                  },
                }) : current);
              }}
            />
          )}
          {assignmentResult?.status === "not-found" && <FirebaseAccessRequestAction user={user} />}
          {message && (
            <p className="mt-3 rounded-[8px] border border-[#F6D8D8] bg-[#FFF7F7] px-3 py-2 text-xs font-semibold text-[#B42318]">
              {message}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
