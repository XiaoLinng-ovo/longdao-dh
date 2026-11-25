import { describe, expect, it } from 'vitest';
import { invitationStatus, inviteUrl, parseInvitationCode, type Invitation } from './enterprise-api';
const code='A_a-'.repeat(10),invitation:Invitation={id:'test',email:'member@example.test',role:'brand_operator',expiresAt:'2099-01-01T00:00:00Z',code};
describe('enterprise invitations',()=>{
  it('accepts code and hash links, never query string codes or unrelated URLs',()=>{
    expect(parseInvitationCode(' '+code+' ')).toBe(code);
    expect(parseInvitationCode('https://app.test/join-enterprise#code='+code)).toBe(code);
    for(const input of ['short','javascript:alert(1)','https://evil.test/other#code='+code,'https://app.test/join-enterprise?code='+code])expect(parseInvitationCode(input)).toBe('');
  });
  it('uses the configured frontend origin and keeps code out of query strings',()=>{
    const url=new URL(inviteUrl({...invitation,webOrigin:'https://app.example.test'}));
    expect(url.origin).toBe('https://app.example.test');expect(url.search).toBe('');expect(url.hash).toBe('#code='+code);expect(url.toString()).not.toContain(invitation.email);
  });
  it('distinguishes pending, accepted, revoked and expired invitations',()=>{
    expect(invitationStatus(invitation)).toBe('pending');expect(invitationStatus({...invitation,usedAt:'2026-01-01'})).toBe('accepted');expect(invitationStatus({...invitation,revokedAt:'2026-01-01'})).toBe('revoked');expect(invitationStatus({...invitation,expiresAt:'2020-01-01'})).toBe('expired');
  });
});
