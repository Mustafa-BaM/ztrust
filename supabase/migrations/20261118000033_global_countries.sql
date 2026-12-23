-- Any country: currencies with their own decimals, the local name and default rate of the sales tax, and an owner who can change both.
-- The rates are starting points for the sign-up form; every business confirms its own in Settings.

create table if not exists public.currencies (
  code char(3) primary key,
  decimals smallint not null default 2,          -- decimals used at the till
  sample_rate numeric not null default 1         -- rough units per US dollar, only to price the sample menu
);
alter table public.currencies enable row level security;
drop policy if exists currencies_read on public.currencies;
create policy currencies_read on public.currencies for select to authenticated, anon using (true);
grant select on public.currencies to authenticated, anon;
insert into public.currencies(code, decimals, sample_rate) values
  ('KWD',3,0.307),
  ('BHD',3,0.376),
  ('OMR',3,0.385),
  ('JOD',3,0.709),
  ('TND',3,3.1),
  ('LYD',3,4.9),
  ('SAR',2,3.75),
  ('AED',2,3.67),
  ('QAR',2,3.64),
  ('EGP',2,49),
  ('USD',2,1),
  ('EUR',2,0.92),
  ('GBP',2,0.79),
  ('LBP',0,89500),
  ('IQD',0,1310),
  ('YER',0,250),
  ('MAD',2,10),
  ('DZD',2,134),
  ('SDG',2,600),
  ('ILS',2,3.7),
  ('MRU',2,40),
  ('TRY',2,34),
  ('PKR',0,278),
  ('INR',2,84),
  ('BDT',2,120),
  ('LKR',2,300),
  ('NPR',2,134),
  ('MVR',2,15.4),
  ('IDR',0,15700),
  ('MYR',2,4.4),
  ('SGD',2,1.34),
  ('PHP',2,57),
  ('THB',2,35),
  ('VND',0,25000),
  ('CNY',2,7.2),
  ('HKD',2,7.8),
  ('TWD',0,32),
  ('JPY',0,150),
  ('KRW',0,1350),
  ('AUD',2,1.5),
  ('NZD',2,1.65),
  ('CAD',2,1.37),
  ('MXN',2,18),
  ('BRL',2,5.5),
  ('ARS',2,1000),
  ('CLP',0,950),
  ('COP',0,4100),
  ('PEN',2,3.75),
  ('CHF',2,0.88),
  ('SEK',2,10.5),
  ('NOK',2,10.8),
  ('DKK',2,6.9),
  ('PLN',2,4),
  ('CZK',2,23),
  ('HUF',0,365),
  ('RON',2,4.6),
  ('RUB',2,92),
  ('UAH',2,41),
  ('KZT',2,480),
  ('UZS',0,12700),
  ('AZN',2,1.7),
  ('ZAR',2,18),
  ('NGN',2,1550),
  ('KES',2,129),
  ('GHS',2,15),
  ('ETB',2,115),
  ('TZS',0,2650),
  ('UGX',0,3700),
  ('XOF',0,605),
  ('XAF',0,605)
on conflict (code) do update set decimals = excluded.decimals, sample_rate = excluded.sample_rate;

alter table public.countries add column if not exists tax_name text not null default 'VAT';
update public.countries set tax_name = 'Sales tax' where code in ('US','JO');
update public.countries set tax_name = 'Tax' where code = 'XX';

insert into public.countries(code, name_en, name_ar, currency, currency_decimals, vat_rate, prices_include_tax, tax_name, default_language, timezone) values
  ('LB','Lebanon','لبنان','LBP',0,11,true,'VAT','ar','Asia/Beirut'),
  ('IQ','Iraq','العراق','IQD',0,0,true,'Sales tax','ar','Asia/Baghdad'),
  ('YE','Yemen','اليمن','YER',0,5,true,'Sales tax','ar','Asia/Aden'),
  ('MA','Morocco','المغرب','MAD',2,20,true,'TVA','ar','Africa/Casablanca'),
  ('DZ','Algeria','الجزائر','DZD',2,19,true,'TVA','ar','Africa/Algiers'),
  ('TN','Tunisia','تونس','TND',3,19,true,'TVA','ar','Africa/Tunis'),
  ('LY','Libya','ليبيا','LYD',3,0,true,'Tax','ar','Africa/Tripoli'),
  ('SD','Sudan','السودان','SDG',2,17,true,'VAT','ar','Africa/Khartoum'),
  ('PS','Palestine','فلسطين','ILS',2,16,true,'VAT','ar','Asia/Hebron'),
  ('MR','Mauritania','موريتانيا','MRU',2,16,true,'TVA','ar','Africa/Nouakchott'),
  ('TR','Türkiye','تركيا','TRY',2,20,true,'KDV','tr','Europe/Istanbul'),
  ('PK','Pakistan','باكستان','PKR',0,18,true,'Sales tax','ur','Asia/Karachi'),
  ('IN','India','الهند','INR',2,18,true,'GST','en','Asia/Kolkata'),
  ('BD','Bangladesh','بنغلاديش','BDT',2,15,true,'VAT','en','Asia/Dhaka'),
  ('LK','Sri Lanka','سريلانكا','LKR',2,18,true,'VAT','en','Asia/Colombo'),
  ('NP','Nepal','نيبال','NPR',2,13,true,'VAT','en','Asia/Kathmandu'),
  ('MV','Maldives','المالديف','MVR',2,8,true,'GST','en','Indian/Maldives'),
  ('ID','Indonesia','إندونيسيا','IDR',0,11,true,'PPN','id','Asia/Jakarta'),
  ('MY','Malaysia','ماليزيا','MYR',2,8,true,'SST','en','Asia/Kuala_Lumpur'),
  ('SG','Singapore','سنغافورة','SGD',2,9,true,'GST','en','Asia/Singapore'),
  ('PH','Philippines','الفلبين','PHP',2,12,true,'VAT','en','Asia/Manila'),
  ('TH','Thailand','تايلاند','THB',2,7,true,'VAT','en','Asia/Bangkok'),
  ('VN','Vietnam','فيتنام','VND',0,10,true,'VAT','en','Asia/Ho_Chi_Minh'),
  ('CN','China','الصين','CNY',2,13,true,'VAT','zh','Asia/Shanghai'),
  ('HK','Hong Kong','هونغ كونغ','HKD',2,0,true,'Tax','zh','Asia/Hong_Kong'),
  ('TW','Taiwan','تايوان','TWD',0,5,true,'VAT','zh','Asia/Taipei'),
  ('JP','Japan','اليابان','JPY',0,10,true,'Consumption tax','en','Asia/Tokyo'),
  ('KR','South Korea','كوريا الجنوبية','KRW',0,10,true,'VAT','en','Asia/Seoul'),
  ('AU','Australia','أستراليا','AUD',2,10,true,'GST','en','Australia/Sydney'),
  ('NZ','New Zealand','نيوزيلندا','NZD',2,15,true,'GST','en','Pacific/Auckland'),
  ('CA','Canada','كندا','CAD',2,5,false,'GST','en','America/Toronto'),
  ('MX','Mexico','المكسيك','MXN',2,16,true,'IVA','es','America/Mexico_City'),
  ('BR','Brazil','البرازيل','BRL',2,0,true,'Tax','pt','America/Sao_Paulo'),
  ('AR','Argentina','الأرجنتين','ARS',2,21,true,'IVA','es','America/Argentina/Buenos_Aires'),
  ('CL','Chile','تشيلي','CLP',0,19,true,'IVA','es','America/Santiago'),
  ('CO','Colombia','كولومبيا','COP',0,19,true,'IVA','es','America/Bogota'),
  ('PE','Peru','بيرو','PEN',2,18,true,'IGV','es','America/Lima'),
  ('EC','Ecuador','الإكوادور','USD',2,15,true,'IVA','es','America/Guayaquil'),
  ('ES','Spain','إسبانيا','EUR',2,21,true,'IVA','es','Europe/Madrid'),
  ('PT','Portugal','البرتغال','EUR',2,23,true,'IVA','pt','Europe/Lisbon'),
  ('FR','France','فرنسا','EUR',2,20,true,'TVA','fr','Europe/Paris'),
  ('DE','Germany','ألمانيا','EUR',2,19,true,'MwSt','de','Europe/Berlin'),
  ('AT','Austria','النمسا','EUR',2,20,true,'USt','de','Europe/Vienna'),
  ('CH','Switzerland','سويسرا','CHF',2,8.1,true,'MWST','de','Europe/Zurich'),
  ('IT','Italy','إيطاليا','EUR',2,22,true,'IVA','en','Europe/Rome'),
  ('NL','Netherlands','هولندا','EUR',2,21,true,'BTW','en','Europe/Amsterdam'),
  ('BE','Belgium','بلجيكا','EUR',2,21,true,'BTW','fr','Europe/Brussels'),
  ('IE','Ireland','أيرلندا','EUR',2,23,true,'VAT','en','Europe/Dublin'),
  ('SE','Sweden','السويد','SEK',2,25,true,'Moms','en','Europe/Stockholm'),
  ('NO','Norway','النرويج','NOK',2,25,true,'MVA','en','Europe/Oslo'),
  ('DK','Denmark','الدنمارك','DKK',2,25,true,'Moms','en','Europe/Copenhagen'),
  ('FI','Finland','فنلندا','EUR',2,25.5,true,'ALV','en','Europe/Helsinki'),
  ('PL','Poland','بولندا','PLN',2,23,true,'VAT','en','Europe/Warsaw'),
  ('CZ','Czechia','التشيك','CZK',2,21,true,'DPH','en','Europe/Prague'),
  ('HU','Hungary','المجر','HUF',0,27,true,'ÁFA','en','Europe/Budapest'),
  ('RO','Romania','رومانيا','RON',2,21,true,'TVA','en','Europe/Bucharest'),
  ('GR','Greece','اليونان','EUR',2,24,true,'VAT','en','Europe/Athens'),
  ('RU','Russia','روسيا','RUB',2,22,true,'НДС','ru','Europe/Moscow'),
  ('UA','Ukraine','أوكرانيا','UAH',2,20,true,'ПДВ','en','Europe/Kyiv'),
  ('KZ','Kazakhstan','كازاخستان','KZT',2,16,true,'НДС','ru','Asia/Almaty'),
  ('UZ','Uzbekistan','أوزبكستان','UZS',0,12,true,'НДС','ru','Asia/Tashkent'),
  ('AZ','Azerbaijan','أذربيجان','AZN',2,18,true,'VAT','en','Asia/Baku'),
  ('ZA','South Africa','جنوب أفريقيا','ZAR',2,15,true,'VAT','en','Africa/Johannesburg'),
  ('NG','Nigeria','نيجيريا','NGN',2,7.5,true,'VAT','en','Africa/Lagos'),
  ('KE','Kenya','كينيا','KES',2,16,true,'VAT','en','Africa/Nairobi'),
  ('GH','Ghana','غانا','GHS',2,15,true,'VAT','en','Africa/Accra'),
  ('ET','Ethiopia','إثيوبيا','ETB',2,15,true,'VAT','en','Africa/Addis_Ababa'),
  ('TZ','Tanzania','تنزانيا','TZS',0,18,true,'VAT','en','Africa/Dar_es_Salaam'),
  ('UG','Uganda','أوغندا','UGX',0,18,true,'VAT','en','Africa/Kampala'),
  ('SN','Senegal','السنغال','XOF',0,18,true,'TVA','fr','Africa/Dakar'),
  ('CI','Côte d''Ivoire','ساحل العاج','XOF',0,18,true,'TVA','fr','Africa/Abidjan'),
  ('CM','Cameroon','الكاميرون','XAF',0,19.25,true,'TVA','fr','Africa/Douala')
on conflict (code) do nothing;

alter table public.tenants drop constraint if exists tenants_vat_rate_range;
alter table public.tenants add constraint tenants_vat_rate_range check (vat_rate >= 0 and vat_rate <= 100);

-- the sample menu is priced from the currency table instead of a fixed list
create or replace function public._demo_amount(p_usd numeric, p_currency text, p_decimals int) returns bigint
language sql stable set search_path = public as $$
  with r as (select p_usd * coalesce((select sample_rate from currencies where code = p_currency), 1) as v),
       s as (select v, case when v < 2 then 0.05 when v < 20 then 0.25 when v < 200 then 1
                            else 5 * power(10, floor(log(v / 200)))::numeric end as step from r)
  select (greatest(round(v / step), 1) * step * power(10, p_decimals))::bigint from s;
$$;
revoke execute on function public._demo_amount(numeric, text, int) from public, anon, authenticated;

-- sign-up: the owner may pick another currency, tax rate, tax name and whether prices include tax
create or replace function public.create_tenant(p jsonb) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := auth.uid();
  c countries%rowtype;
  v_tenant uuid;
  v_profile text;
  v_fam text;
  v_features jsonb;
  v_cur text;
  v_dec smallint;
  v_rate numeric;
begin
  if v_uid is null then raise exception 'sign in first' using errcode = '42501'; end if;
  select * into c from countries where code = upper(coalesce(p->>'country_code',''));
  if not found then raise exception 'unknown country %', p->>'country_code'; end if;
  v_cur := upper(coalesce(nullif(p->>'currency',''), c.currency));
  select decimals into v_dec from currencies where code = v_cur;
  if v_dec is null then raise exception 'unknown currency %', v_cur using errcode = 'ZT422'; end if;
  v_rate := coalesce(nullif(p->>'vat_rate','')::numeric, c.vat_rate);
  if v_rate < 0 or v_rate > 100 then raise exception 'the tax rate must be between 0 and 100' using errcode = 'ZT422'; end if;
  v_profile := coalesce(nullif(p->>'business_profile',''),
                 case coalesce(nullif(p->>'business_type',''),'retail') when 'food' then 'restaurant' when 'mixed' then 'restaurant'
                                                                        when 'services' then 'salon' else 'grocery' end);
  select family into v_fam from business_profiles where key = v_profile;
  if v_fam is null then raise exception 'unknown business type %', v_profile using errcode = 'ZT422'; end if;
  -- callers that send only business_type (older apps) keep the five modules that existed before business types
  v_features := _profile_features(v_profile) || case when nullif(p->>'business_profile','') is null
                     then '{"kitchen":true,"recipes":true,"delivery":true,"credit":true,"purchasing":true}'::jsonb else '{}'::jsonb end;

  insert into tenants(name, name_ar, country_code, currency, currency_decimals, default_language, business_type, business_profile, features,
                      tax_number, vat_rate, prices_include_tax, brand_color, settings)
  values (p->>'name', p->>'name_ar', c.code, v_cur, v_dec,
          coalesce(nullif(p->>'language',''), c.default_language),
          case when p->>'business_type' = 'mixed' then 'mixed' when v_fam = 'food' then 'food' when v_fam = 'services' then 'services' else 'retail' end::business_type,
          v_profile, v_features,
          nullif(p->>'tax_number',''), v_rate,
          coalesce((p->>'prices_include_tax')::boolean, c.prices_include_tax),
          coalesce(nullif(p->>'brand_color',''), '#2346D8'),
          jsonb_build_object('tax_label', coalesce(nullif(trim(p->>'tax_label'),''), c.tax_name)))
  returning id into v_tenant;

  insert into branches(tenant_id, code, name, name_ar, address, timezone)
  values (v_tenant, 'B01', coalesce(nullif(p->>'branch_name',''), 'Main branch'), p->>'branch_name_ar',
          p->>'branch_address', c.timezone);

  perform _seed_roles(v_tenant);

  insert into memberships(tenant_id, user_id, role, display_name, pin_hash)
  values (v_tenant, v_uid, 'owner', coalesce(nullif(p->>'display_name',''), 'Owner'),
          case when length(coalesce(p->>'pin','')) >= 4 then crypt(p->>'pin', gen_salt('bf')) end);

  insert into accounts(tenant_id, code, name_en, name_ar, type, system_key)
  select v_tenant, code, name_en, name_ar, type, system_key from coa_template;

  if (v_features->>'kitchen')::boolean then
    insert into kitchen_stations(tenant_id, branch_id, name, name_ar, is_default)
    select v_tenant, id, 'Kitchen', 'المطبخ', true from branches where tenant_id = v_tenant;
  end if;
  return v_tenant;
end $$;
