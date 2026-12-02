BEGIN;
CREATE OR REPLACE FUNCTION public.submit_order_request(payload jsonb)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE c uuid; r uuid; ref text; item jsonb; p public.products%ROWTYPE;
BEGIN
 IF jsonb_typeof(payload->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(payload->'items') NOT BETWEEN 1 AND 30 THEN RAISE EXCEPTION 'Invalid cart'; END IF;
 INSERT INTO public.customers(name,company,email,phone) VALUES(payload->>'name',payload->>'company',payload->>'email',payload->>'phone') RETURNING id INTO c;
 INSERT INTO public.order_requests(customer_id,deadline,fulfillment,notes,artwork_name,artwork_path) VALUES(c,(payload->>'deadline')::date,payload->>'fulfillment',payload->>'notes',payload->>'artwork_name',payload->>'artwork_path') RETURNING id,reference INTO r,ref;
 FOR item IN SELECT value FROM jsonb_array_elements(payload->'items') LOOP
  SELECT * INTO p FROM public.products WHERE id=(item->>'product_id')::uuid AND active FOR SHARE;
  IF NOT FOUND OR (item->>'quantity')::integer < p.moq THEN RAISE EXCEPTION 'Product unavailable or below minimum quantity'; END IF;
  INSERT INTO public.order_items(order_request_id,product_id,name,quantity,color,branding,notes) VALUES(r,p.id,p.name,(item->>'quantity')::integer,item->>'color',item->>'branding',item->>'notes');
 END LOOP;
 RETURN ref;
END; $$;
REVOKE ALL ON FUNCTION public.submit_order_request(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_order_request(jsonb) TO service_role;
COMMIT;
