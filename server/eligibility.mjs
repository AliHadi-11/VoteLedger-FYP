import {requireThat,text} from './common.mjs';

export const MAX_PARTICIPANTS=300, MAX_CANDIDATES=100, NOTA_ID='voteledger-nota';
export function ageOn(dateOfBirth,at=Date.now()){
 const birth=new Date(dateOfBirth+'T00:00:00Z'),day=new Date(at);
 return day.getUTCFullYear()-birth.getUTCFullYear()-(day.getUTCMonth()<birth.getUTCMonth()||(day.getUTCMonth()===birth.getUTCMonth()&&day.getUTCDate()<birth.getUTCDate())?1:0);
}
export function voterProfile(value){
 requireThat(value&&typeof value==='object'&&!Array.isArray(value),'eligibility_profile_required');
 const dob=value.dateOfBirth;
 requireThat(typeof dob==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(dob)&&Number.isFinite(Date.parse(dob))&&new Date(dob).toISOString().slice(0,10)===dob&&dob<=''+new Date().toISOString().slice(0,10),'invalid_date_of_birth');
 requireThat(value.consent===true,'consent_required');
 const code=v=>text(v||'',0,80).toUpperCase();
 return {fatherName:text(value.fatherName||'',0,100),dateOfBirth:dob,nationality:text(value.nationality,2,80).toUpperCase(),country:text(value.country,2,80).toUpperCase(),region:text(value.region,2,100).toUpperCase(),nationalConstituency:code(value.nationalConstituency),provincialConstituency:code(value.provincialConstituency),consent:true};
}
export function electionPolicy(value={}){
 requireThat(value&&typeof value==='object'&&!Array.isArray(value),'invalid_election_policy');
 const scope=value.scope||'global',contestType=value.contestType||'general',minAge=value.minAge??18,maxVoters=value.maxVoters??MAX_PARTICIPANTS,membershipMode=value.membershipMode||'open';
 requireThat(['open','fixed'].includes(membershipMode)&&['local','global'].includes(scope)&&['general','mna','mpa'].includes(contestType)&&Number.isInteger(minAge)&&minAge>=18&&minAge<=100&&Number.isInteger(maxVoters)&&maxVoters>=3&&maxVoters<=MAX_PARTICIPANTS,'invalid_election_policy');
 const region=text(value.region||'',0,100).toUpperCase(),constituency=text(value.constituency||'',0,80).toUpperCase();
 requireThat(scope!=='local'||region.length>=2,'local_region_required');
 requireThat(contestType==='general'||constituency.length>=2,'constituency_required');
 return {scope,contestType,region,constituency,minAge,maxVoters,membershipMode,nationality:contestType==='general'?text(value.nationality||'',0,80).toUpperCase():'PAKISTANI',requireVerified:value.requireVerified===true,allowNota:value.allowNota!==false};
}
export function eligibilityReason(user,policy,at=Date.now()){
 if(user.role!=='voter'||!user.approved||user.blocked||!user.mfaEnabled||!user.commitment)return 'account_not_ready';
 if(!policy)return null;
 if(!user.profile?.consent||(policy.requireVerified!==false?!user.eligibilityVerified:!user.eligibilityVerified&&!user.eligibilityScreened))return 'profile_not_verified';
 if(!Number.isFinite(ageOn(user.profile.dateOfBirth,at))||ageOn(user.profile.dateOfBirth,at)<policy.minAge)return 'minimum_age';
 if(policy.nationality&&user.profile.nationality!==policy.nationality)return 'nationality';
 if(policy.scope==='local'&&user.profile.region!==policy.region)return 'region';
 if(policy.contestType==='mna'&&user.profile.nationalConstituency!==policy.constituency)return 'national_constituency';
 if(policy.contestType==='mpa'&&user.profile.provincialConstituency!==policy.constituency)return 'provincial_constituency';
 return null;
}
