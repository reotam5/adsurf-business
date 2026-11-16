import {useTranslation} from "react-i18next";
export function PackPurchaseTerms(){const {t}=useTranslation();return <p className="billing-note" style={{fontSize:12,lineHeight:1.6,whiteSpace:"pre-wrap"}}>{t("pack.refundPolicy")}</p>;}
