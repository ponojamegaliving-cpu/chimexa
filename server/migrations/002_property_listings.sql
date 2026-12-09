IF NOT EXISTS (SELECT 1 FROM dbo.SchemaMigrations WHERE [Version] = N'002_property_listings')
BEGIN
    CREATE TABLE dbo.PropertyListings (
        [Id] NVARCHAR(100) NOT NULL PRIMARY KEY,
        [PropertyJson] NVARCHAR(MAX) NOT NULL,
        [CreatedAt] DATETIME2 NOT NULL CONSTRAINT DF_PropertyListings_CreatedAt DEFAULT SYSUTCDATETIME(),
        CONSTRAINT CK_PropertyListings_PropertyJson CHECK (ISJSON([PropertyJson]) = 1)
    );

    INSERT INTO dbo.SchemaMigrations ([Version]) VALUES (N'002_property_listings');
END;
