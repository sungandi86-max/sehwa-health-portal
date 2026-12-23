import { firebaseV2MenuItems } from './firebaseV2Navigation.js';
import { quickMenuItems } from './fallbackData.js';
const entry = (id) => firebaseV2MenuItems.find(item => item.id === id);
export const portalMenuItems = [
  entry('upload'),
  {id:'myStatus',title:'나의 제출·이수 현황',description:'공단·결핵검진 및 CPR 이수 현황',href:'/my-submission-status'},
  {id:'educationCenter',title:'교직원 교육센터',description:'교육 일정 · 교육 대상 확인 · QR 출석 안내',href:'/training'},
  {...quickMenuItems.find(item=>item.id==='studentCare'),href:'/student-care'},
  entry('education'),
  {...quickMenuItems.find(item=>item.id==='resources'),href:'/resources'}, entry('faq'),
];
export function isPortalMenuActive(pathname, href) {
  return pathname === href || pathname.startsWith(`${href}/`);
}
