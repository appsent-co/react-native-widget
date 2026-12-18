import React from 'react';
import useBaseUrl from '@docusaurus/useBaseUrl';

export default function PackageHeader() {
  const standard = useBaseUrl('/header-1x.png');
  const retina = useBaseUrl('/header.png');
  return (
    <h1 className="package-header">
      <img
        src={standard}
        srcSet={`${standard} 1x, ${retina} 2x`}
        alt="@appsent-co/react-native-widget"
        width={1280}
        height={360}
      />
    </h1>
  );
}
