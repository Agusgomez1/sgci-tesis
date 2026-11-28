import type { SaleValidation } from '../../backend/src/shared/sale-validation.ts';
import { displayStockTime } from './api/stock.ts';
import { saleIssueMessage } from './sale-validation.ts';

export function ProductIssues({ validation, productId, id }: { validation: SaleValidation | null | undefined; productId: string; id: string }) {
  const issues = validation?.issues.filter(issue => 'productId' in issue && issue.productId === productId) ?? [];
  return issues.length ? <ul className="sale-product-issues" id={id}>{issues.map(issue => <li key={issue.reason}>{saleIssueMessage(issue)}</li>)}</ul> : null;
}

export function ValidationNotice({ validation, visibleProducts }: { validation: SaleValidation | null | undefined; visibleProducts: string[] }) {
  if (!validation) return null;
  const productIssues = validation.issues.filter(issue => 'productId' in issue);
  return <div className="session-message sale-validation" role="alert">
    <strong>{productIssues.length ? 'Revisá estos productos antes de continuar' : 'Revisá la operación antes de continuar'}</strong>
    <p>Observado el {displayStockTime(validation.observedAt)} (Buenos Aires). No reserva stock ni garantiza disponibilidad actual.</p>
    {validation.issues.filter(issue => !('productId' in issue)).map(issue => <p key={issue.reason}>{saleIssueMessage(issue)}</p>)}
    {productIssues.some(issue => 'productId' in issue && !visibleProducts.includes(issue.productId)) && <>
      <p>También hay motivos en renglones aún no mostrados. Podés consultar más renglones del detalle.</p>
      <ul>{productIssues.filter(issue => 'productId' in issue && !visibleProducts.includes(issue.productId)).map(issue =>
        <li key={`${'productId' in issue ? issue.productId : ''}-${issue.reason}`}><span className="sale-reference">{'productId' in issue && issue.productId}</span>: {saleIssueMessage(issue)}</li>)}</ul>
    </>}
  </div>;
}
