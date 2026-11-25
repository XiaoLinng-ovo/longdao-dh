import { Link } from 'react-router-dom';
import { ProductRecreationPrep } from './ProductRecreationPrep';

type Props = React.ComponentProps<typeof ProductRecreationPrep>;

export function ProductRecreationPage(props: Props) {
  return <div className="page recreation-page">
    <header className="page-header" style={{ justifyContent: 'flex-end' }}>
      <div className="inline-actions"><Link className="btn outline" to="/creation-history">创作记录</Link></div>
    </header>
    <ProductRecreationPrep {...props} />
  </div>;
}
