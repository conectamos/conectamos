import type {EncryptionRegistrationStore} from './flow-fixture-encryption-registration'
import type {FlowFixtureDb} from './flow-fixture-pg'

export function createPgFixtureEncryptionRegistrationStore(db:FlowFixtureDb):EncryptionRegistrationStore{
 return {
  async reserve(row){
    const result=await db.query(`INSERT INTO movil_flow_fixture.encryption_registration
      (case_ref,phone_digest,flow_digest,approval_digest,spki_sha256)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING case_ref`,
      [row.caseRef,row.phoneDigest,row.flowDigest,row.approvalDigest,row.spkiSha256])
    return result.rowCount===1
  },
  async finish(caseRef,phoneDigest,state){
    const result=await db.query(`UPDATE movil_flow_fixture.encryption_registration SET state=$3,finished_at=clock_timestamp()
      WHERE case_ref=$1 AND phone_digest=$2 AND state='reserved' RETURNING case_ref`,[caseRef,phoneDigest,state])
    if(result.rowCount!==1)throw new Error('FLOW_FIXTURE_ENCRYPTION_REGISTRATION_RECONCILIATION_REQUIRED')
  },
 }
}
