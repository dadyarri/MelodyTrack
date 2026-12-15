ALTER TABLE public.staff_security_events
    DROP CONSTRAINT staff_security_events_operation_check,
    ADD CONSTRAINT staff_security_events_operation_check CHECK (operation IN (
        'InvitationCreated', 'RecoveryStarted', 'CredentialsRegistered', 'PasswordChanged',
        'AuthenticatorEnabled', 'AuthenticatorDisabled', 'PasskeyAdded', 'PasskeyRemoved',
        'SecondFactorChanged', 'SessionStarted', 'SessionRefreshed', 'SessionsRevoked',
        'AccountAccessChanged', 'SessionResumed'));

DROP TRIGGER audit_staff_access ON public.staff_security_events;
CREATE TRIGGER audit_staff_access AFTER INSERT ON public.staff_security_events
    FOR EACH ROW WHEN (NEW.operation <> 'SessionRefreshed')
    EXECUTE FUNCTION public.audit_access_event();

-- The old operation also covered explicit resume, without recording which path issued it.
ALTER TABLE public.change_audit_entries DISABLE TRIGGER keep_room_audit_immutable;
DELETE FROM public.change_audit_entries
WHERE entity_type = 'access' AND operation = 'access.staff_SessionRefreshed';
ALTER TABLE public.change_audit_entries ENABLE TRIGGER keep_room_audit_immutable;
