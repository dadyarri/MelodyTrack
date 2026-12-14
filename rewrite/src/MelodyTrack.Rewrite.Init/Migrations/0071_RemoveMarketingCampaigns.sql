LOCK TABLE public.marketing_campaigns IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.marketing_campaigns) THEN
        RAISE EXCEPTION 'Cannot remove marketing_campaigns while it contains records'
            USING ERRCODE = '23514';
    END IF;
END;
$$;

DROP TABLE public.marketing_campaigns;
DROP TYPE public.marketing_discount_kind, public.marketing_terms_kind;
