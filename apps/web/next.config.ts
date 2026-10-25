import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  
  
  
  
  output: "standalone",
  
  
  
  
  
  
  
  
  
  transpilePackages: ["@alacak-takip/shared", "@alacak-takip/domain"],
  webpack: (config) => {
    
    
    
    
    
    
    config.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js"],
    };
    return config;
  },
};

export default nextConfig;
