import type { FlowRecord, FlowStatus, FlowStore } from './flow-fixture'

export interface FlowFixtureDb {
  query: (sql:string,values:unknown[])=>Promise<{rows:Record<string,unknown>[];rowCount:number|null}>
}

/** Single-statement CAS transitions; callers must use the restricted fixture role. */
export function createPgFlowFixtureStore(db:FlowFixtureDb):FlowStore {
  const table='movil_flow_fixture.attempt'
  return {
    async reserve(r){
      const result=await db.query(`INSERT INTO ${table}
        (case_ref,request_ref,recipient_ref,scope_digest,token_digest,source_digest,attempt_id,created_at,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING case_ref`,
        [r.caseRef,r.requestRef,r.recipientRef,r.scopeDigest,r.tokenDigest,r.sourceDigest,r.attemptId,r.createdAt,r.expiresAt])
      return result.rowCount===1
    },
    async current(caseRef){
      const found=await db.query(`SELECT case_ref AS "caseRef",request_ref AS "requestRef",recipient_ref AS "recipientRef",
        scope_digest AS "scopeDigest",token_digest AS "tokenDigest",source_digest AS "sourceDigest",
        outbound_digest AS "outboundDigest",event_digest AS "eventDigest",completion_source_digest AS "completionSourceDigest",completion_at AS "completionAt",
        link_state AS "linkState",link_attempt_id AS "linkAttemptId",link_outbound_digest AS "linkOutboundDigest",
        state AS status,attempt_id AS "attemptId",
        created_at AS "createdAt",expires_at AS "expiresAt",received_count AS "receivedCount",
        remaining_count AS "remainingCount",required_count AS "requiredCount" FROM ${table} WHERE case_ref=$1`,[caseRef])
      if(found.rowCount!==1)return null
      const r=found.rows[0]
      return {...r,createdAt:new Date(r.createdAt as string).toISOString(),expiresAt:new Date(r.expiresAt as string).toISOString(),
        completionAt:r.completionAt?new Date(r.completionAt as string).toISOString():null} as FlowRecord
    },
    async accept(caseRef,scopeDigest,outboundDigest){
      const result=await db.query(`UPDATE ${table} SET state='accepted',outbound_digest=$3
        WHERE case_ref=$1 AND scope_digest=$2 AND state='reserved' RETURNING case_ref`,[caseRef,scopeDigest,outboundDigest])
      return result.rowCount===1
    },
    async uncertain(caseRef,scopeDigest){
      await db.query(`UPDATE ${table} SET state='uncertain' WHERE case_ref=$1 AND scope_digest=$2 AND state='reserved'`,[caseRef,scopeDigest])
    },
    async finish(caseRef,scopeDigest,eventDigest,completionSourceDigest,completionAt,result:FlowStatus,counts){
      const changed=await db.query(`UPDATE ${table} SET state=$4,event_digest=$3,received_count=$5,remaining_count=$6,required_count=$7,completion_source_digest=$8,completion_at=$9
        WHERE case_ref=$1 AND scope_digest=$2 AND state='accepted' AND event_digest IS NULL RETURNING case_ref`,
        [caseRef,scopeDigest,eventDigest,result,counts.receivedCount,counts.remainingCount,counts.requiredCount,completionSourceDigest,completionAt])
      if(changed.rowCount===1)return 'registered'
      const found=await db.query(`SELECT 1 AS exact FROM ${table} WHERE case_ref=$1 AND scope_digest=$2
        AND event_digest=$3 AND state=$4 AND received_count=$5 AND remaining_count=$6 AND required_count=$7
        AND completion_source_digest=$8 AND completion_at=$9`,
        [caseRef,scopeDigest,eventDigest,result,counts.receivedCount,counts.remainingCount,counts.requiredCount,completionSourceDigest,completionAt])
      return found.rowCount===1?'duplicate':'blocked'
    },
    async reserveLink(caseRef,scopeDigest,attemptId){
      const result=await db.query(`UPDATE ${table} SET link_state='reserved',link_attempt_id=$3
        WHERE case_ref=$1 AND scope_digest=$2 AND state='received' AND link_state='none' RETURNING case_ref`,[caseRef,scopeDigest,attemptId])
      return result.rowCount===1
    },
    async acceptLink(caseRef,scopeDigest,outboundDigest){
      const result=await db.query(`UPDATE ${table} SET link_state='accepted',link_outbound_digest=$3
        WHERE case_ref=$1 AND scope_digest=$2 AND state='received' AND link_state='reserved' RETURNING case_ref`,[caseRef,scopeDigest,outboundDigest])
      return result.rowCount===1
    },
    async uncertainLink(caseRef,scopeDigest){
      await db.query(`UPDATE ${table} SET link_state='uncertain'
        WHERE case_ref=$1 AND scope_digest=$2 AND state='received' AND link_state='reserved'`,[caseRef,scopeDigest])
    },
  }
}
