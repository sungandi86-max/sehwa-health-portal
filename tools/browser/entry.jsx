import Center from "../../src/pages/FirebaseSubmissionsPage.jsx";
import Header from "../../src/components/Header.jsx";
import { demoDates } from "./nhisDemoDates.js";
import { NhisWorkspace } from "../../src/pages/FirebaseNhisCheckupsPage.jsx";
import { CheckupGuidance } from "../../src/pages/FirebaseCheckupsPage.jsx";
import Home from "../../src/pages/HomePage.jsx";
import HealthPanel from "../../src/components/HealthScreeningTypeAdminPanel.jsx";
import HealthScreeningTypePanel from "../../src/components/HealthScreeningTypePanel.jsx";
import MyStatus, { NhisStatusCard } from "../../src/pages/MySubmissionStatusPage.jsx";
import TrainingAdmin from '../../src/pages/FirebaseTrainingAdminPage.jsx';
import Submissions from '../../src/pages/FirebaseAdminSubmissionsPage.jsx';
import Status from '../../src/pages/FirebaseSubmissionStatusPage.jsx';
import StaffStatus from '../../src/pages/FirebaseStaffSubmissionStatusAdminPage.jsx';
import React from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserRouter,Routes,Route} from 'react-router-dom';
import Faq from '../../src/pages/FirebaseFaqPage.jsx';
import {default as Training,TrainingDetailPage} from '../../src/pages/TrainingCenterPage.jsx';
import Attendance from '../../src/pages/TrainingAttendancePage.jsx';
import AdminGate from '../../src/components/FirebaseAdminRoleAccessGate.jsx';
import StaffGate from '../../src/components/FirebaseStaffSubmissionAccessGate.jsx';
import StudentGate from '../../src/components/FirebaseStudentHealthAccessGate.jsx';
import Qr from '../../src/pages/FirebaseTrainingQrPage.jsx';
import {TrainingQrContent} from '../../src/pages/FirebaseTrainingQrPage.jsx';
import AdminAttendance from '../../src/pages/FirebaseTrainingAttendanceAdminPage.jsx';
import {TrainingGroupManager} from '../../src/components/TrainingGroupManager.jsx';
import {TrainingAttendanceContent} from '../../src/pages/TrainingAttendancePage.jsx';
import '../../src/index.css';
const bundleEvents=[
 {eventId:'EVENT-A',title:'연구부 교직원 연수',date:'2026-10-21',department:'연구부',ownerStaffId:'OWNER-A',ownerName:'담당 A'},
 {eventId:'EVENT-B',title:'정보보안 교육',date:'2026-10-21',department:'정보부',ownerStaffId:'OWNER-B',ownerName:'담당 B'},
 {eventId:'EVENT-C',title:'학생안전 예방교육',date:'2026-10-21',department:'학생안전부',ownerStaffId:'OWNER-C',ownerName:'담당 C'},
];
const bundleGroup={groupId:'GROUP-ABC',name:'부서 공동 필수교육',managerStaffId:'OWNER-A',managerName:'담당 A',revision:3,ready:true,lockedAt:null,canEdit:true,canManageQr:true,eventIds:bundleEvents.map(item=>item.eventId),events:bundleEvents.map(item=>({...item,approved:true,canApprove:false}))};
const bundleCheck=async()=>({ok:true,group:{groupId:bundleGroup.groupId,name:bundleGroup.name,revision:3},items:bundleEvents.map(item=>({eventId:item.eventId,title:item.title,eligible:true,reason:''})),canSubmit:true});
const bundleSubmit=async()=>({ok:true,eventIds:bundleEvents.map(item=>item.eventId),signedAt:'2026-10-21T07:00:00.000Z',cprProjectionSynced:true});
const fixtureLink={path:"/fixture/training-messenger-attendance?challenge=msg_fixture",expiresAt:"2026-12-31T01:00:00Z"};
const fixtureQrEvent=(use)=>({eventId:"EVENT-A","교육명":"합성 교육","사용여부":use});
const fixtureQrEvents=async()=>({items:[fixtureQrEvent("사용")]});
const fixtureDisabledQrEvents=async()=>({items:[fixtureQrEvent("미사용")]});
const fixtureAttendanceSummary=async()=>({counts:{target:85,signed:0,excluded:0},rows:[]});
const fixtureLoadLink=async()=>({link:null});
const fixtureChangeLink=async(_,action)=>({link:action==="issue"?fixtureLink:null});
const fixtureCheckMessenger=async()=>({ok:true,items:[{eventId:"EVENT-A",title:"합성 교육",eligible:true}],canSubmit:true});
let tbRouteFixture = { screeningType: "employment", revision: 1, source: "self" };
const loadFixtureTbSelf = async () => ({ item: tbRouteFixture });
const saveFixtureTbSelf = async ({ screeningType, expectedRevision }) => {
 if (expectedRevision !== tbRouteFixture.revision) throw new Error("Revision changed");
 tbRouteFixture = { screeningType, revision: expectedRevision + 1, source: "self", selfChoice: { screeningType } };
 return { item: tbRouteFixture };
};
const loadFixtureTbAdmin = async () => ({
 items: ["nhis", "employment", "individual", "group", "none", "other", null].map((screeningType, index) => ({
  staffId: `S${index}`, name: `합성 대상 ${index + 1}`, screeningType, revision: 1, source: "self",
 })),
});
const nhisFixtureRequest=async(query,body,signal)=>{
 const page=new URLSearchParams(location.search);
 const demo=localStorage.getItem('nhisFixtureSession')||crypto.randomUUID();
 localStorage.setItem('nhisFixtureSession',demo);
 const params=new URLSearchParams({role:page.get('role')||'staff',phase:page.get('phase')||'spring',demo,
  calendarYear:body?.calendarYear ?? query.calendarYear ?? 2026,...query});
 const response=await fetch(`/fixture-api/nhis?${params}`,{method:body?'POST':'GET',signal,
  ...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 if(query.scope==='deferralExport'&&response.ok)return response.blob();
 const data=await response.json();
 if(!response.ok)throw Object.assign(new Error(data.message),{status:response.status});
 return data;
};
const fixtureCheckups = [
 {id:'health',title:'1학년 건강검진 안내',details:[],startAt:'2026-12-20',endAt:'2026-12-22',linkUrl:'https://example.test/health'},
 {id:'tb',title:'2·3학년 결핵검진 안내',details:[]},
 {id:'urine',title:'2·3학년 소변검사 안내',details:[]},
 {id:'staff-tb',title:'교직원 결핵검진 안내',details:[],linkLabel:'결핵검진 자료 보기',linkUrl:'https://example.test/tb'},
];
// Keep the real home and center components on synthetic data in the loopback fixture.
if (["/", "/firebase-submissions"].includes(location.pathname) && new URLSearchParams(location.search).has("menuDemo")) {
 const localFetch = window.fetch.bind(window);
 window.fetch = async (url, options = {}) => {
  if (String(url).startsWith("/fixture-api/nhis?")) return localFetch(url, options);
  if (String(url).includes("resource=nhis-checkups")) {
   const data = await nhisFixtureRequest({calendarYear:2026}, options.body && JSON.parse(options.body), options.signal);
   return Response.json(data);
  }
  return Response.json({ok:true, notices:[], schedules:[], uploads:["cpr","tb","infection"].map(submissionType=>({submissionType}))});
 };
}
function NhisFixture() {
 const params=new URLSearchParams(location.search);
 const role=params.get('role')||'staff';
 const phase=params.get('phase')||'spring';
 const link=(nextRole,nextPhase)=>`/fixture/nhis?role=${nextRole}&phase=${nextPhase}`;
 return <><nav aria-label="합성 시연 전환" className="mx-auto flex max-w-6xl flex-wrap gap-3 px-4 py-2 text-sm">
  <strong>합성 시연 · {demoDates[phase]}</strong>
  <a href={link('staff',phase)}>교직원</a><a href={link('health',phase)}>보건교사</a><a href={link('clerk',phase)}>행정실</a>
  <a href={link(role,'spring')}>연초 조사</a><a href={link(role,'autumn')}>연말 조사</a>
  <a href={link(role,'next')}>2027년 시연</a>
  {role==='clerk'&&phase==='autumn'&&<a href="/fixture-api/nhis-sample.pdf" download>합성 EDI PDF 다운로드</a>}
 </nav>{params.has('links') ? <main className="mx-auto max-w-3xl space-y-3 px-3">
  <CheckupGuidance checkups={fixtureCheckups}/>
 </main> : params.has('status') ? <main className="mx-auto max-w-3xl px-3">
  <NhisStatusCard uid={role} year={phase==='next'?2027:2026} request={nhisFixtureRequest} />
 </main> :
  <NhisWorkspace initialYear={phase==='next'?2027:2026} entry={params.get('view') || (role==='health'?'admin':role==='clerk'?'edi':null)} request={nhisFixtureRequest}/>}</>;
}
createRoot(document.getElementById('root')).render(<BrowserRouter><Header/><Routes>
 <Route path="/firebase-submissions" element={<Center/>}/>
 <Route path="/" element={<Home config={{appName:"합성 온라인 보건실",subtitle:"합성 테스트"}}/>}/>
 <Route path="/my-submission-status" element={<MyStatus/>}/>
 <Route path="/fixture/nhis" element={<NhisFixture/>}/>
 <Route path="/fixture/training-messenger-admin" element={<TrainingQrContent displayName="합성 관리자" eventId="EVENT-A"
   loadTrainings={location.search ? fixtureDisabledQrEvents : fixtureQrEvents} loadSummary={fixtureAttendanceSummary}
   loadLink={fixtureLoadLink} changeLink={fixtureChangeLink}/>}/>
 <Route path="/fixture/training-messenger-attendance" element={<TrainingAttendanceContent displayName="합성 교직원"
   id="EVENT-A" challenge={new URLSearchParams(location.search).get("challenge")} checkAttendance={fixtureCheckMessenger}/>}/>
 <Route path="/fixture/tb-three-routes" element={<main className="mx-auto max-w-5xl space-y-3 p-3">
  <HealthScreeningTypePanel load={loadFixtureTbSelf} save={saveFixtureTbSelf}/>
  <HealthPanel load={loadFixtureTbAdmin}/>
 </main>}/>
 <Route path="/firebase-checkups/nhis" element={<NhisFixture/>}/>
 <Route path="/fixture/tb-panel" element={<AdminGate>{()=> <HealthPanel initialSchoolYear={2026} reviewContext={{staffId:"S0",submissionId:"tb-exact",schoolYear:2026,screeningType:"공단 확인서"}}/>}</AdminGate>}/>
 <Route path="/firebase-admin/trainings" element={<TrainingAdmin/>}/>
 <Route path="/firebase-admin/submissions" element={<Submissions/>}/>
 <Route path="/firebase-admin/submission-status" element={<Status/>}/>
 <Route path="/firebase-admin/staff-submission-status" element={<StaffStatus/>}/>
 <Route path="/firebase-faq" element={<Faq/>}/>
 <Route path="/training" element={<Training/>}/><Route path="/training/:eventId" element={<TrainingDetailPage/>}/>
 <Route path="/training/attendance/:eventId" element={<Attendance/>}/>
 <Route path="/training/attendance/group/:eventGroupId" element={<Attendance group/>}/>
 <Route path="/fixture/staff" element={<StaffGate readOnly>{()=> <p>protected-staff</p>}</StaffGate>}/>
 <Route path="/fixture/write" element={<StaffGate>{()=> <p>protected-write</p>}</StaffGate>}/>
 <Route path="/fixture/admin" element={<AdminGate>{()=> <p>protected-admin</p>}</AdminGate>}/>
 <Route path="/fixture/homeroom" element={<StudentGate>{()=> <p>protected-homeroom</p>}</StudentGate>}/>
 <Route path="/firebase-admin/trainings/:eventId/qr" element={<Qr/>}/>
 <Route path="/firebase-admin/trainings/:eventId/attendance" element={<AdminAttendance/>}/>
 <Route path="/firebase-admin/trainings/:eventId/final-sheet" element={<AdminAttendance finalSheet/>}/>
 <Route path="/fixture/training-groups" element={<main className="mx-auto max-w-[1500px] space-y-4 p-4"><TrainingGroupManager hasTopLevelAdminAccess loadCandidates={async()=>({items:bundleEvents})} loadGroups={async()=>({actorStaffId:'OWNER-A',items:[bundleGroup]})} saveGroup={async()=>({ok:true})} approveEvent={async()=>({ok:true})} createQr={async()=>({ok:true,path:'/training/attendance/group/GROUP-ABC?challenge=fixture',expiresAt:'2099-01-01T00:00:00.000Z',group:{groupId:bundleGroup.groupId,name:bundleGroup.name,revision:3,events:bundleEvents.map(({eventId,title})=>({eventId,title}))}})}/></main>}/>
 <Route path="/fixture/training-group-attendance" element={<TrainingAttendanceContent displayName="합성 교직원" group id="GROUP-ABC" challenge="fixture" checkAttendance={bundleCheck} submitAttendance={bundleSubmit}/>}/>
</Routes></BrowserRouter>);
